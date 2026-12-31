// Gemini Notebook (NotebookLM) connects to the browser extension through ExtendLM's MCP server.
// This file holds the plugin's state and actions. The windows are in ui/ and the server calls in mcp/.

import { getLanguage, MarkdownView, normalizePath, Notice, Plugin, TFile, TFolder, Vault, type Editor, type TAbstractFile, type WorkspaceLeaf } from "obsidian";

import { currentAccount } from "./accounts";
import { CHAT_VIEW_TYPE, CLIENT_NAME, MCP_SERVER_URL, SCOPES } from "./config";
import { setLocale, t, tCount, type MessageKey } from "./i18n";
import { LinkedNotes } from "./linkedNotes";
import { describeError, explainCode, explainError, isConnectionProblem } from "./messages";
import { ExtendLMApi, NOTE_MAX_CHARS, UPLOAD_EXTENSIONS, usableSourceIds, type Account, type Answer, type Artifact, type ChatTurn, type Notebook, type NotebookChat, type NotebookLimits, type NotebookSource, type NotebookTarget, type NotebookUsage, type SourceText } from "./mcp/api";
import { McpClient } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { isAllowedServerUrl } from "./mcp/http";
import { randomToken } from "./mcp/pkce";
import { Session } from "./mcp/session";
import { isExportedByExtendLM, noteToSourceText } from "./noteText";
import { obsidianHttp } from "./obsidian/http";
import { addedText, CHAT_SYNC_MS, turnsToAdd } from "./chatSync";
import { fitting, inFolder, sameWatch, WATCH_CHECK_MS, WATCH_SETTLE_MS, watchPlan, type WatchedFolder, type WatchFile, type WatchPlan } from "./folderWatch";
import { chatMarkdown, chatTurnMarkdown, toSavedTurn } from "./chatTurns";
import { CHAT_TURNS, itemDocument, saveNotebook, type SaveVault } from "./notebookSave";
import { folderSetting, rememberedAfter, rememberedFolder } from "./savedFolder";
import { noteFiles } from "./obsidian/noteFiles";
import { SecretSessionStore } from "./obsidian/secretStore";
import { DEFAULT_SETTINGS, MAX_SAVED_TURNS, notebookLabel, readSettings, type PluginSettings, type SavedChat, type SavedNotebook, type SavedTurn, type SyncedChatNote } from "./settings";
import { StudioTracker, type StudioJob, type VaultFiles, safeFileName } from "./studio";
import { renameDownloads, type StudioDownload } from "./studioDownloads";
import { offAfterChoice, sameIds, sourceSelection } from "./sourceSelection";
import type { StudioConfig, StudioKind, StudioLanguage } from "./studioConfig";
import { afterStudioConfigRead, isStudioConfigDue, readStudioConfig, savedStudioConfig, studioConfigUrl } from "./studioConfigLoader";
import { languagesFor, matchLanguage, requestOptions, STUDIO_SAVE_FORMATS, studioKindsFrom, type StudioKindInfo } from "./studioKinds";
import { citationId, linkedPath, NoteSync, type NoteItem, type SendKind, type SendReport } from "./sync";
import { renderChatSyncRow } from "./ui/chatSyncRow";
import { ChatView, type RefreshScope } from "./ui/chatView";
import { confirm, showMessage } from "./ui/confirmModal";
import { GenerateModal } from "./ui/generateModal";
import { showImportingDialog } from "./ui/importingModal";
import { showLimitsDialog } from "./ui/limitsModal";
import { pickSources } from "./ui/sourceSelectModal";
import { chooseImports, chooseSync } from "./ui/notesModal";
import { pickVaultFile } from "./ui/fileSuggest";
import { chooseFolder } from "./ui/folderModal";
import { chooseNotebookSave } from "./ui/notebookSaveModal";
import { accountLabel, NEW_NOTEBOOK, pickMindMap, pickNotebook } from "./ui/pickers";
import { SettingsTab } from "./ui/settingsTab";
import { SignInModal } from "./ui/signInModal";
import { fileTypeKey, fileTypeLabel, sourceTypeKey, sourceTypeLabel } from "./ui/sourceTypes";
import { kindKey, kindLabel } from "./ui/studioPanel";
import { promptText } from "./ui/textPrompt";
import { showImportFolderDialog, showSyncedFoldersDialog } from "./ui/watchFolderModal";

const ACCOUNTS_CACHE_MS = 60_000;
/** What a plan allows changes rarely: it is read at most this often. */
const LIMITS_CACHE_MS = 10 * 60_000;
/** After a run of the watched folder that the browser was away for, the next one waits this long. */
const WATCH_RETRY_MS = 5 * 60_000;

/** What the limits dialog shows: the plan, how full the notebook and the account are, and the usage meter. */
export interface LimitsReading {
  /** The notebook in use, when there is one. */
  notebook?: string;
  sources?: number;
  /** How many notebooks the account has, when their list was read. */
  notebooks?: number;
  limits: NotebookLimits;
  /** Null when Gemini Notebook gave no reading. */
  usage: NotebookUsage | null;
}
const SOURCES_CACHE_MS = 120_000;
/** An account's list of notebooks is read at most this often: opening the selector again shows what was read. */
const NOTEBOOKS_CACHE_MS = 5 * 60_000;
const SUMMARY_NOTICE_MS = 10_000;
/** Where saves start when no note is open and no folder is remembered; it is made when first used. */
const DEFAULT_FOLDER = "Gemini Notebook";
/** How long the text of a download stays in memory for the app to save it. */
const DOWNLOAD_URL_MS = 60_000;
const STUDIO_POLL_MS = 30_000;
const LANGUAGE_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;

/** What the sidebar's status line shows about the way to the browser. */
export type ConnectionState = "signed_out" | "unknown" | "checking" | "connected" | "disconnected" | "error";

export interface PluginStatus {
  connection: ConnectionState;
  /** Why it is disconnected or in error. */
  error?: unknown;
  /** What the plugin is doing right now, in the user's words. */
  activity: string | null;
}

export interface AskOptions {
  signal: AbortSignal;
  /** Files to add to the notebook (or refresh there) before asking. */
  files: TFile[];
  onStatus: (status: string) => void;
}

export interface AskResult {
  notebookId: string;
  answer: Answer;
  titles: ReadonlyMap<string, string>;
}

export interface GenerateChoice {
  info: StudioKindInfo;
  options: Record<string, string>;
  prompt: string;
  language: string;
  /** Null leaves the finished item in Studio. An empty string saves it at the vault root. */
  folder: string | null;
}

const isNote = (file: TAbstractFile): file is TFile => file instanceof TFile && file.extension === "md";

/** A note, or a file of a type Gemini Notebook takes as a source. */
export const isSendable = (file: TAbstractFile): file is TFile => file instanceof TFile && (file.extension === "md" || UPLOAD_EXTENSIONS.includes(file.extension.toLowerCase()));

const notesIn = (folder: TFolder): TFile[] => {
  const notes: TFile[] = [];
  Vault.recurseChildren(folder, (child) => {
    if (isNote(child)) notes.push(child);
  });
  return notes;
};

/** Files that are being sent to a notebook right now: what the Sources tab's "Importing…" and its dialog show. */
export interface ImportRun {
  /** The folder that is imported or kept in sync; none when the files were picked. */
  folder?: string;
  notebook: string;
  /** The file that is being sent, counted from 1; 0 before the first. */
  index: number;
  total: number;
  title: string;
  /** Stop was pressed. */
  stopping: boolean;
  stop: () => void;
}

/** One folder's files on their way, over the batches they go in. */
interface FolderSending {
  abort: AbortController;
  run: ImportRun | null;
  sent: number;
}

export default class ExtendLMPlugin extends Plugin {
  override settings: PluginSettings = readSettings(DEFAULT_SETTINGS);
  session!: Session;
  api!: ExtendLMApi;
  tracker!: StudioTracker;
  status: PluginStatus = { connection: "unknown", activity: null };
  private sync!: NoteSync;
  private linkedNotes!: LinkedNotes;
  private notesBusy = false;
  private studioSaveBusy = false;
  private unloaded = false;
  private chatSyncing: Promise<void> | null = null;
  /** Account number → what its plan allows, as last read. */
  private limitsCache = new Map<string, { at: number; limits: NotebookLimits }>();
  /** Something happened in a watched folder since the folders were last looked at. */
  private watchDirty = true;
  /** New files that were empty or still being written when the watched folders were last looked at. */
  private watchWaiting = 0;
  private watchRetryAt = 0;
  private watchRun: Promise<void> | null = null;
  /** How long a new file stays unchanged before it is sent. */
  watchSettle: { note: number; file: number } = WATCH_SETTLE_MS;
  /** The Studio items that are being saved together: their summary replaces a line for each. */
  private readonly savingMany = new Set<string>();
  /** A whole-notebook save that is running; aborting it stops the save. */
  private notebookSave: AbortController | null = null;
  private serverUrl = MCP_SERVER_URL;
  /** The Generate dialog's options as read from ExtendLM's website; null while the built-in ones are in use. */
  private remoteStudio: StudioConfig | null = null;
  private studioKindList: StudioKindInfo[] | null = null;
  private readingStudioConfig = false;
  private accountsCache: { at: number; accounts: Account[] } | null = null;
  private sourcesCache: { notebookId: string; at: number; sources: NotebookSource[] } | null = null;
  /** Account number → its notebooks as last read. */
  private notebooksCache = new Map<string, { at: number; notebooks: Notebook[] }>();

  override async onload(): Promise<void> {
    setLocale(getLanguage());
    this.settings = readSettings((await this.loadData()) as Partial<PluginSettings> | null);
    if (isAllowedServerUrl(this.settings.serverUrl)) this.serverUrl = this.settings.serverUrl;

    this.session = new Session(obsidianHttp, new SecretSessionStore(this.app), this.serverUrl);
    this.api = new ExtendLMApi(new McpClient(obsidianHttp, this.serverUrl, this.session), obsidianHttp, () => randomToken(18));
    this.sync = new NoteSync(this.api, this.settings.sent, this.settings.sentNotes, this.settings.recent, () => this.saveSettings());
    this.linkedNotes = new LinkedNotes(this.api, this.settings.sentNotes, noteFiles(this.app.vault), () => this.saveSettings());
    this.tracker = new StudioTracker(
      this.api,
      this.settings.jobs,
      this.vaultFiles(),
      () => this.saveSettings(),
      (job) => this.target(job),
      (job) => this.studioJobChanged(job),
      this.settings.studioDownloads,
    );
    // A row shows that its item is being saved; nothing has to be read again for that.
    this.tracker.savingChanged = () => this.refreshViews();
    this.status.connection = this.session.isSignedIn() ? "unknown" : "signed_out";
    this.remoteStudio = savedStudioConfig(this.settings.studioConfig, studioConfigUrl(this.serverUrl));

    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("message-circle", t("command_open_chat"), () => void this.openChat());
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addCommands();
    this.addMenus();
    this.register(() => this.notebookSave?.abort());
    this.register(() => {
      this.unloaded = true;
      this.tracker.stopDownloads();
    });

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        let changed = this.sync.renamed(oldPath, file.path);
        if (renameDownloads(this.settings.studioDownloads, oldPath, file.path)) {
          changed = true;
          this.refreshViews();
        }
        // The chat note that is kept in sync is still that note after it was moved or renamed.
        const chatNote = this.settings.chatNote;
        if (chatNote?.path === oldPath) {
          chatNote.path = file.path;
          this.chatSyncChanged();
          changed = true;
        }
        // A watched folder is still that folder after it, or a folder above it, was moved or renamed.
        for (const watch of this.settings.watches) {
          if (file instanceof TFolder && (watch.folder === oldPath || watch.folder.startsWith(oldPath + "/"))) {
            watch.folder = file.path + watch.folder.slice(oldPath.length);
            changed = true;
          }
          if (inFolder(file.path, watch.folder)) this.watchDirty = true;
        }
        if (changed) void this.saveSettings();
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (this.sync.deleted(file.path)) void this.saveSettings();
      }),
    );
    // Studio items that were started keep being looked at, also after a restart.
    this.registerInterval(window.setInterval(() => void this.checkStudio(true), STUDIO_POLL_MS));
    // Chat sync and Studio downloads share a timer. Each has its own opt-in.
    this.registerInterval(window.setInterval(() => {
      void this.syncChat();
      void this.syncStudioDownloads();
    }, CHAT_SYNC_MS));
    // The watched folders are looked at when something happened in one, or while a new file is still being written.
    this.registerInterval(
      window.setInterval(() => {
        if (this.settings.watches.length > 0 && (this.watchDirty || this.watchWaiting > 0) && Date.now() >= this.watchRetryAt) void this.syncWatchedFolders();
      }, WATCH_CHECK_MS),
    );
    this.app.workspace.onLayoutReady(() => {
      void this.checkStudio(true);
      void this.syncStudioDownloads();
      this.refreshStudioConfig();
      // What is added to a watched folder is looked at soon. Registered once Obsidian has listed the vault:
      // while it starts, every file counts as created.
      const touched = (file: TAbstractFile): void => {
        if (this.settings.watches.some((watch) => inFolder(file.path, watch.folder))) this.watchDirty = true;
      };
      this.registerEvent(this.app.vault.on("create", touched));
      this.registerEvent(this.app.vault.on("modify", touched));
    });
  }

  /** Opens Obsidian's settings on this plugin's tab: the gear at the top of the sidebar. */
  openSettings(): void {
    // Obsidian's settings window is not part of its published API; where it is missing, nothing happens.
    const settings = (this.app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } }).setting;
    settings?.open?.();
    settings?.openTabById?.(this.manifest.id);
  }

  /** The kinds of Studio items with the options on offer now. */
  studioKinds(): readonly StudioKindInfo[] {
    return (this.studioKindList ??= studioKindsFrom(this.remoteStudio));
  }

  /** The options config read from ExtendLM's website, for the texts it brings; null with the built-in options. */
  studioConfig(): StudioConfig | null {
    return this.remoteStudio;
  }

  /**
   * Reads the Generate dialog's options from ExtendLM's website when the copy is old (twice a day at most).
   * Nothing waits for it: a dialog shows what is there, and what was read is used from the next one on.
   */
  refreshStudioConfig(): void {
    const url = studioConfigUrl(this.serverUrl);
    if (this.readingStudioConfig || !isStudioConfigDue(this.settings.studioConfig, url, Date.now())) return;
    this.readingStudioConfig = true;
    void readStudioConfig(obsidianHttp, url)
      .then(async (read) => {
        this.settings.studioConfig = afterStudioConfigRead(this.settings.studioConfig, url, read, Date.now());
        this.remoteStudio = savedStudioConfig(this.settings.studioConfig, url);
        this.studioKindList = null;
        await this.saveSettings();
      })
      // Not saved: it is read again at the next start. The options in use stay valid either way.
      .catch(() => undefined)
      .finally(() => (this.readingStudioConfig = false));
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Shows what went wrong and what to do. A cancelled action needs no message. */
  report(error: unknown): void {
    if (isMcpError(error) && error.kind === "cancelled") return;
    this.noteProblem(error);
    new Notice(explainError(error), SUMMARY_NOTICE_MS);
  }

  /** Brings open sidebars up to date; with a scope, that part reads the server again. */
  refreshViews(scope?: RefreshScope): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.refresh(scope);
    }
  }

  /** The chat note in sync or its switch changed: the sidebar's sync icon follows. */
  chatSyncChanged(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.syncChanged();
    }
  }

  // What is being sent right now

  private readonly imports: ImportRun[] = [];
  private readonly importListeners = new Set<() => void>();

  importsNow(): readonly ImportRun[] {
    return this.imports;
  }

  /** Tells the listener whenever what is being sent changes; the function it returns ends that. */
  onImportsChanged(listener: () => void): () => void {
    this.importListeners.add(listener);
    return () => {
      this.importListeners.delete(listener);
    };
  }

  /** Stops what is being sent: what went through stays in the notebook, the rest is not sent. */
  stopImports(): void {
    for (const run of this.imports) {
      if (run.stopping) continue;
      run.stopping = true;
      run.stop();
    }
    this.importsChanged();
  }

  /** The dialog that says what is being sent right now, with Stop. */
  showImporting(): void {
    showImportingDialog(this.app, this);
  }

  private beginImport(notebook: string, total: number, stop: () => void, folder?: string): ImportRun {
    const run: ImportRun = { folder, notebook, index: 0, total, title: "", stopping: false, stop };
    this.imports.push(run);
    this.importsChanged();
    return run;
  }

  private importProgress(run: ImportRun, index: number, total: number, title: string): void {
    run.index = index;
    run.total = total;
    run.title = title;
    this.importsChanged();
  }

  private endImport(run: ImportRun): void {
    const at = this.imports.indexOf(run);
    if (at < 0) return;
    this.imports.splice(at, 1);
    this.importsChanged();
  }

  private importsChanged(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.importsChanged();
    }
    for (const listener of this.importListeners) listener();
  }

  private refreshStatus(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.renderStatus();
    }
  }

  // Status

  /** Says in the sidebar what is going on; null when it is over. */
  setActivity(activity: string | null): void {
    this.status.activity = activity;
    this.refreshStatus();
  }

  /** A revoked session must hide the notebook and tabs just like a manual sign-out. */
  private showSignedOut(): void {
    this.tracker.stopDownloads();
    this.accountsCache = null;
    this.sourcesCache = null;
    this.notebooksCache.clear();
    this.status = { connection: "signed_out", activity: null };
    this.refreshViews();
  }

  /** A failure that says the browser side is gone also changes the status line. */
  private noteProblem(error: unknown): void {
    if (isConnectionProblem(error)) this.status = { ...this.status, connection: "disconnected", error };
    else if (isMcpError(error) && error.kind === "network") this.status = { ...this.status, connection: "error", error };
    else if (isMcpError(error) && error.kind === "sign_in_required") return this.showSignedOut();
    else return;
    this.refreshStatus();
  }

  /** Asks the server whether the extension is connected. It is not counted as an action. */
  async checkStatus(): Promise<void> {
    if (!this.session.isSignedIn()) return this.showSignedOut();
    if (this.status.connection === "checking") return;
    this.status = { ...this.status, connection: "checking", error: undefined };
    this.refreshStatus();
    try {
      const connected = await this.api.extensionConnected();
      this.status = { ...this.status, connection: connected ? "connected" : "disconnected", error: connected ? undefined : new McpError("tool", "extension_disconnected", { code: "extension_disconnected" }) };
    } catch (error) {
      if (isMcpError(error) && error.kind === "sign_in_required") return this.showSignedOut();
      this.status = { ...this.status, connection: isConnectionProblem(error) ? "disconnected" : "error", error };
    }
    this.refreshStatus();
  }

  // Signing in and out

  /** Opens the sign-in dialog; true once the user approved in the browser. */
  signIn(scope: string = SCOPES, clientId?: string): Promise<boolean> {
    return new Promise((resolve) => {
      new SignInModal(
        this.app,
        obsidianHttp,
        { resourceUrl: this.serverUrl, clientName: CLIENT_NAME, scope, clientId, pageText: { done: t("sign_in_page_done"), refused: t("sign_in_page_refused") } },
        (session) => {
          if (session) {
            this.session.adopt(session);
            this.accountsCache = null;
            this.status = { ...this.status, connection: "unknown", error: undefined };
            new Notice(t("sign_in_done"));
            this.refreshViews();
            void this.checkStatus();
            void this.syncStudioDownloads();
          }
          resolve(session !== null);
        },
      ).open();
    });
  }

  async signOut(): Promise<void> {
    this.tracker.stopDownloads();
    await this.session.signOut();
    this.showSignedOut();
    new Notice(t("sign_out_done"));
  }

  /**
   * Runs work that needs the server. When the user is not signed in, or the server wants approval for more
   * access, it asks once and runs the work again.
   */
  async withAccess<T>(work: () => Promise<T>): Promise<T> {
    if (!this.session.isSignedIn() && !(await this.signIn())) throw new McpError("cancelled", "Not signed in");
    try {
      const result = await work();
      if (this.status.connection !== "connected") {
        this.status = { ...this.status, connection: "connected", error: undefined };
        this.refreshStatus();
      }
      return result;
    } catch (error) {
      if (!isMcpError(error)) throw error;
      if (error.kind === "tool") this.accountsCache = null;
      if (error.kind === "sign_in_required") {
        this.noteProblem(error);
        if (await this.signIn()) return work();
        throw new McpError("cancelled", "Not signed in");
      }
      if (error.kind === "more_access_required") {
        // The same registration, approved again with the scopes the server listed.
        if (await this.signIn(error.detail.scope ?? SCOPES, this.session.clientId())) return work();
        throw new McpError("cancelled", "Access was not approved");
      }
      // A notebook that was deleted in Gemini Notebook answers like a broken reply. Say what really happened.
      if (error.kind === "tool" && (error.detail.code === "notebooklm_response_invalid" || error.detail.code === "notebooklm_unavailable") && (await this.notebookIsGone())) {
        const gone = new McpError("tool", "notebook_not_found", { code: "notebook_not_found" });
        this.noteProblem(gone);
        throw gone;
      }
      this.noteProblem(error);
      throw error;
    }
  }

  /** Whether the chosen notebook is missing from its account's list. False when that cannot be found out. */
  private async notebookIsGone(): Promise<boolean> {
    const notebook = this.settings.notebook;
    if (!notebook) return false;
    try {
      const account = (await this.accounts(true)).find((candidate) => candidate.authUserId === notebook.authUserId);
      if (!account) return false;
      const notebooks = await this.api.notebooks(account);
      this.notebooksCache.set(account.authUserId, { at: Date.now(), notebooks });
      return !notebooks.some((candidate) => candidate.id === notebook.id);
    } catch {
      return false;
    }
  }

  // Accounts and notebooks

  private async accounts(fresh = false): Promise<Account[]> {
    const cached = this.accountsCache;
    if (!fresh && cached && Date.now() - cached.at < ACCOUNTS_CACHE_MS) return cached.accounts;
    const accounts = await this.api.accounts();
    this.accountsCache = { at: Date.now(), accounts };
    return accounts;
  }

  /** The browser connection that has the notebook's Google account signed in right now. */
  async target(notebook: { id: string; authUserId: string } | { notebookId: string; authUserId: string }): Promise<NotebookTarget> {
    const accounts = await this.accounts();
    const account = accounts.find((candidate) => candidate.authUserId === notebook.authUserId);
    if (!account) {
      this.accountsCache = null;
      const code = accounts.length === 0 ? "extension_disconnected" : "notebook_user_not_found";
      throw new McpError("tool", code, { code });
    }
    return { extensionConnection: account.extensionConnection, authUserId: account.authUserId, notebookId: "id" in notebook ? notebook.id : notebook.notebookId };
  }

  async checkConnection(): Promise<string> {
    const accounts = await this.withAccess(() => this.accounts(true));
    if (accounts.length === 0) throw new McpError("tool", "extension_disconnected", { code: "extension_disconnected" });
    return tCount("settings_connection_ok", accounts.length);
  }

  /** The Google accounts signed in in the connected browser, for the sidebar's selector. */
  async googleAccounts(fresh = false): Promise<Account[]> {
    // Asked for by the reload button: the lists of notebooks are read anew as well.
    if (fresh) this.notebooksCache.clear();
    return this.withAccess(() => this.accounts(fresh));
  }

  /** The account in use among these: the one chosen in the sidebar, or what stands in for it. */
  accountIn(accounts: readonly Account[]): Account | undefined {
    return currentAccount(accounts, this.settings.accountId, this.settings.notebook?.authUserId);
  }

  /**
   * Switches the sidebar to another Google account. The notebook that was in use stays with its account, and
   * the other account comes back with the notebook it had; without one, the sidebar asks to select a notebook.
   */
  async useAccount(account: Pick<Account, "authUserId" | "email">): Promise<void> {
    const notebook = this.settings.notebook;
    if (this.settings.accountId === account.authUserId && (notebook === undefined || notebook.authUserId === account.authUserId)) return;
    if (notebook) this.settings.lastNotebooks[notebook.authUserId] = notebook;
    this.settings.accountId = account.authUserId;
    this.settings.notebook = Object.hasOwn(this.settings.lastNotebooks, account.authUserId) ? this.settings.lastNotebooks[account.authUserId] : undefined;
    this.sourcesCache = null;
    await this.saveSettings();
    this.refreshViews();
    new Notice(t("account_chosen", { account: accountLabel(account) }));
  }

  /** The Google account to work in: the one chosen at the top of the sidebar. Nothing is asked. */
  private async chooseAccount(): Promise<Account | null> {
    const accounts = await this.withAccess(() => this.accounts());
    if (accounts.length === 0) throw new McpError("tool", "extension_disconnected", { code: "extension_disconnected" });
    return this.accountIn(accounts) ?? null;
  }

  /** Asks for a name and makes the notebook; null when the user gave none. */
  private async createNotebook(account: Account): Promise<Notebook | null> {
    const made: { notebook: Notebook | null } = { notebook: null };
    // The dialog stays open with a spinner while Gemini Notebook makes the notebook, and says so when it fails.
    const title = await promptText(this.app, {
      title: t("new_notebook_title"),
      placeholder: t("new_notebook_placeholder"),
      confirmLabel: t("new_notebook_create"),
      busyLabel: t("new_notebook_creating"),
      work: async (name) => {
        const created = await this.withAccess(() => this.api.createNotebook(account, name));
        // It is in the selector's list at once, without reading the list again.
        this.notebooksCache.get(account.authUserId)?.notebooks.unshift(created);
        made.notebook = created;
      },
    });
    return title ? made.notebook : null;
  }

  /** Switches to a notebook that was just made and says so in a dialog. */
  private async useCreated(created: Notebook, account: Pick<Account, "authUserId">): Promise<SavedNotebook> {
    const notebook = await this.useNotebook(created, account, true);
    await showMessage(this.app, { title: t("new_notebook_created_title"), text: t("new_notebook_created", { notebook: notebookLabel(notebook, t("notebook_untitled")) }) });
    return notebook;
  }

  private async useNotebook(chosen: Notebook, account: Pick<Account, "authUserId">, quiet = false): Promise<SavedNotebook> {
    const notebook: SavedNotebook = { id: chosen.id, title: chosen.title, emoji: chosen.emoji, authUserId: account.authUserId };
    this.settings.notebook = notebook;
    this.settings.accountId = account.authUserId;
    this.settings.lastNotebooks[account.authUserId] = notebook;
    this.sourcesCache = null;
    await this.saveSettings();
    this.refreshViews();
    if (!quiet) new Notice(t("notebook_chosen", { notebook: notebookLabel(notebook, t("notebook_untitled")) }));
    return notebook;
  }

  /** Makes a new notebook and switches to it; the sidebar's "+" button. */
  async newNotebook(): Promise<SavedNotebook | null> {
    const account = await this.chooseAccount();
    if (!account) return null;
    const created = await this.createNotebook(account);
    return created ? this.useCreated(created, account) : null;
  }

  /**
   * The notebooks of the account in use. The list is read at most every five minutes, so opening the selector
   * again costs no request; the reload button next to the account reads it anew.
   */
  private async listedNotebooks(): Promise<{ authUserId: string; notebooks: Notebook[] } | null> {
    const fresh = (authUserId: string | undefined): { authUserId: string; notebooks: Notebook[] } | null => {
      // The number is a string and "0" is a valid one.
      const cached = authUserId === undefined ? undefined : this.notebooksCache.get(authUserId);
      return authUserId !== undefined && cached && Date.now() - cached.at < NOTEBOOKS_CACHE_MS ? { authUserId, notebooks: cached.notebooks } : null;
    };
    const known = fresh(this.settings.accountId ?? this.settings.notebook?.authUserId);
    if (known) return known;
    const account = await this.chooseAccount();
    if (!account) return null;
    const read = fresh(account.authUserId);
    if (read) return read;
    const loading = new Notice(t("pick_notebook_loading"), 0);
    try {
      const notebooks = await this.withAccess(() => this.api.notebooks(account));
      this.notebooksCache.set(account.authUserId, { at: Date.now(), notebooks });
      return { authUserId: account.authUserId, notebooks };
    } finally {
      loading.hide();
    }
  }

  /**
   * Reads the notebooks of the account in use again, whatever the age of the list: the button next to the
   * notebook selector. A notebook in use that was renamed in the browser gets its new name.
   */
  async reloadNotebooks(): Promise<void> {
    const account = await this.chooseAccount();
    if (!account) return;
    this.notebooksCache.delete(account.authUserId);
    const listed = await this.listedNotebooks();
    if (!listed) return;
    const current = this.settings.notebook;
    const found = current && current.authUserId === listed.authUserId ? listed.notebooks.find((notebook) => notebook.id === current.id) : undefined;
    if (current && found && (found.title !== current.title || found.emoji !== current.emoji)) {
      const renamed: SavedNotebook = { ...current, title: found.title, emoji: found.emoji };
      this.settings.notebook = renamed;
      this.settings.lastNotebooks[renamed.authUserId] = renamed;
      await this.saveSettings();
      this.refreshViews();
    }
    new Notice(tCount("notebooks_reloaded", listed.notebooks.length));
  }

  /** Lets the user pick a notebook of the account in use, or make a new one. */
  async chooseNotebook(): Promise<SavedNotebook | null> {
    const listed = await this.listedNotebooks();
    if (!listed) return null;
    const chosen = await pickNotebook(this.app, listed.notebooks);
    if (!chosen) return null;
    if (chosen !== NEW_NOTEBOOK) return this.useNotebook(chosen, listed);
    const account = await this.chooseAccount();
    const created = account ? await this.createNotebook(account) : null;
    return created && account ? this.useCreated(created, account) : null;
  }

  private async currentNotebook(): Promise<SavedNotebook> {
    const notebook = this.settings.notebook ?? (await this.chooseNotebook());
    if (!notebook) throw new McpError("cancelled", "No notebook chosen");
    return notebook;
  }

  // Sources

  /** The chosen notebook's sources, read at most every two minutes unless asked to read anew. */
  async sources(fresh = false): Promise<NotebookSource[]> {
    const notebook = await this.currentNotebook();
    const cached = this.sourcesCache;
    if (!fresh && cached && cached.notebookId === notebook.id && Date.now() - cached.at < SOURCES_CACHE_MS) return cached.sources;
    const sources = await this.withAccess(async () => this.api.sources(await this.target(notebook)));
    this.sourcesCache = { notebookId: notebook.id, at: Date.now(), sources };
    return sources;
  }

  isSourceEnabled(sourceId: string): boolean {
    const notebook = this.settings.notebook;
    return !notebook || !(this.settings.disabledSources[notebook.id] ?? []).includes(sourceId);
  }

  async setSourceEnabled(sourceId: string, enabled: boolean): Promise<void> {
    const notebook = this.settings.notebook;
    if (!notebook) return;
    const off = new Set(this.settings.disabledSources[notebook.id] ?? []);
    if (enabled) off.delete(sourceId);
    else off.add(sourceId);
    if (off.size > 0) this.settings.disabledSources[notebook.id] = [...off];
    else delete this.settings.disabledSources[notebook.id];
    await this.saveSettings();
    this.sourceChoiceChanged();
  }

  /** The chosen notebook's sources as they were last read, without asking the server; null before a read. */
  private knownSources(): NotebookSource[] | null {
    const notebook = this.settings.notebook;
    return notebook && this.sourcesCache?.notebookId === notebook.id ? this.sourcesCache.sources : null;
  }

  /** What the "Sources" link says: all of them, or how many of how many once the list was read. */
  sourcesLinkText(): string {
    const notebook = this.settings.notebook;
    const selection = sourceSelection(this.knownSources(), notebook ? (this.settings.disabledSources[notebook.id] ?? []) : []);
    if (selection === "all") return t("sources_link_all");
    if (selection === "limited") return t("sources_link_limited");
    return t("sources_link_some", { on: selection.on, count: selection.of });
  }

  /**
   * Asks which sources questions and Studio items use: the same choice as the switches of the Sources tab,
   * in a dialog. Resolves whether the choice changed.
   */
  async chooseSources(): Promise<boolean> {
    const notebook = await this.currentNotebook();
    const sources = await this.sources();
    const off = this.settings.disabledSources[notebook.id] ?? [];
    const chosen = await pickSources(
      this.app,
      notebookLabel(notebook, t("notebook_untitled")),
      sources.filter((source) => source.kind === "source"),
      (id) => !off.includes(id),
      this.settings.sourceOrder,
    );
    if (!chosen) return false;
    // The dialog was about this notebook, whatever is chosen in the sidebar by now.
    const next = offAfterChoice(sources, this.settings.disabledSources[notebook.id] ?? [], chosen);
    if (sameIds(next, this.settings.disabledSources[notebook.id] ?? [])) return false;
    if (next.length > 0) this.settings.disabledSources[notebook.id] = next;
    else delete this.settings.disabledSources[notebook.id];
    await this.saveSettings();
    this.refreshViews();
    return true;
  }

  /** How many sources a question or a Studio item would use now; `fresh` reads the list of sources again. */
  async enabledSourceCount(fresh = false): Promise<number> {
    return (await this.enabledSourceIds(fresh)).length;
  }

  /** The same from the list of sources that was read last, however long ago; null when none was read. */
  knownSourceCount(): number | null {
    const notebook = this.settings.notebook;
    const cached = this.sourcesCache;
    if (!notebook || !cached || cached.notebookId !== notebook.id) return null;
    return usableSourceIds(cached.sources, (id) => this.isSourceEnabled(id)).length;
  }

  /** The links that name the choice follow it; nothing is read again. */
  private sourceChoiceChanged(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.renderSourceLinks();
    }
  }

  /** Ready sources that are switched on: what a question or a Studio item may use. */
  private async enabledSourceIds(fresh: boolean): Promise<string[]> {
    const sources = await this.sources(fresh);
    // Switches of sources that are gone are dropped along the way.
    const notebook = this.settings.notebook;
    const off = notebook ? this.settings.disabledSources[notebook.id] : undefined;
    if (notebook && off) {
      const live = off.filter((id) => sources.some((source) => source.id === id));
      if (live.length !== off.length) {
        if (live.length > 0) this.settings.disabledSources[notebook.id] = live;
        else delete this.settings.disabledSources[notebook.id];
        await this.saveSettings();
      }
    }
    return usableSourceIds(sources, (id) => this.isSourceEnabled(id));
  }

  /** Review before writing. Bind every call to the notebook shown in the dialog, even if the user switches. */
  async manageNotes(action: "import" | "sync"): Promise<void> {
    if (this.notesBusy) {
      new Notice(t("notes_busy"));
      return;
    }
    this.notesBusy = true;
    let done = 0;
    let total = 0;
    const label = t(action === "import" ? "notes_import" : "notes_sync");
    const progress = new Notice(label + "…", 0);
    try {
      const notebook = await this.currentNotebook();
      const name = notebookLabel(notebook, t("notebook_untitled"));
      const run = <T>(work: (target: NotebookTarget) => Promise<T>): Promise<T> =>
        this.withAccess(async () => work(await this.target(notebook)));
      if (action === "import") {
        const available = await run((target) => this.linkedNotes.available(target));
        if (!available.length) {
          new Notice(t("notes_none"));
          return;
        }
        const choice = await chooseImports(this.app, name, available, this.studioFolder());
        if (!choice) return;
        total = choice.ids.length;
        for (const id of choice.ids) {
          progress.setMessage(label + " · " + (done + 1) + "/" + total);
          await run((target) => this.linkedNotes.importNote(target, id, choice.folder));
          done++;
        }
      } else {
        if (!Object.keys(this.settings.sentNotes[notebook.id] ?? {}).length) {
          new Notice(t("notes_unlinked"));
          return;
        }
        const changes = await run((target) => this.linkedNotes.preview(target));
        if (!changes.length) {
          new Notice(t("notes_current"));
          return;
        }
        const choices = await chooseSync(this.app, name, changes);
        total = choices.length;
        for (const { change, direction } of choices) {
          progress.setMessage(label + " · " + (done + 1) + "/" + total);
          await run((target) => this.linkedNotes.apply(target, change, direction));
          done++;
        }
      }
    } catch (error) {
      this.report(error);
    } finally {
      progress.hide();
      this.notesBusy = false;
      if (total) {
        new Notice(label + " · " + done + "/" + total);
        this.sourcesCache = null;
        this.refreshViews("sources");
      }
    }
  }

  // Sending notes and files

  private itemFor(file: TFile): NoteItem {
    const item: NoteItem = { path: file.path, title: file.basename, mtime: file.stat.mtime, read: () => this.app.vault.cachedRead(file) };
    if (file.extension !== "md") item.file = { name: file.name, read: () => this.app.vault.readBinary(file) };
    return item;
  }

  /**
   * Sends the open file to the notebook as a source; the sidebar's "Send open file as source" button. With
   * nothing open, or with a file that cannot be a source, the user picks what to send instead.
   */
  async sendActiveFile(): Promise<void> {
    const open = this.openFile();
    const file = open && isSendable(open) ? open : await pickVaultFile(this.app, t("sources_pick_file"), isSendable);
    if (file) await this.sendFiles([file], "source");
  }

  /**
   * "Add files": the user ticks files of the vault in a dialog, and they are sent to the notebook in use as
   * sources. The dialog is the question, so sending several asks nothing more unless a source is replaced.
   */
  async addFiles(): Promise<void> {
    try {
      const notebook = await this.currentNotebook();
      const name = notebookLabel(notebook, t("notebook_untitled"));
      // What ExtendLM's export wrote into the vault is not sent back, so it is not offered either.
      const files = this.app.vault
        .getFiles()
        .filter((file) => isSendable(file) && !(this.settings.skipExported && isNote(file) && isExportedByExtendLM(this.app.metadataCache.getFileCache(file)?.frontmatter)));
      if (files.length === 0) {
        new Notice(t("files_add_none"));
        return;
      }
      // A file the notebook has already says so: it was sent from here, and its source is still there. When
      // the notebook cannot be read right now, what was sent from here is what is known.
      const sent = this.settings.sent[notebook.id] ?? {};
      const live = await this.sources()
        .then((sources) => new Set(sources.map((source) => source.id)))
        .catch(() => null);
      const inNotebook = (path: string): boolean => {
        const record = sent[path];
        if (!record) return false;
        return live === null || live.has(record.id) || (record.parts ?? []).some((id) => live.has(id));
      };
      const items = files.map((file) => {
        const type = fileTypeKey(file.extension);
        const folder = file.parent && !file.parent.isRoot() ? file.parent.path : "";
        const detail = fileTypeLabel(type) + (inNotebook(file.path) ? " · " + t("files_in_notebook") : "");
        return { id: file.path, title: file.extension === "md" ? file.path.slice(0, -3) : file.path, detail, type, date: file.stat.mtime, folder };
      });
      const choice = await chooseImports(this.app, name, items, "", {
        title: t("sources_add_file"),
        desc: t("files_add_desc", { notebook: name }),
        choose: t("files_add_choose"),
        selected: (count) => t("files_add_selected", { count }),
        button: t("files_add_button"),
        typeLabel: fileTypeLabel,
        typeTip: t("files_filter_tip"),
        noFolder: true,
      });
      if (!choice) return;
      const chosen = choice.ids.flatMap((path) => {
        const file = this.app.vault.getFileByPath(path);
        return file ? [file] : [];
      });
      await this.sendFiles(chosen, "source", true);
    } catch (error) {
      this.report(error);
    }
  }

  /** `picked`: the user chose exactly these files in a dialog, so sending several is not asked about again. */
  async sendFiles(files: TFile[], kind: SendKind = "source", picked = false): Promise<void> {
    const sendable = files.filter((file) => (kind === "note" ? isNote(file) : isSendable(file)));
    const wanted = this.settings.skipExported ? sendable.filter((file) => !isNote(file) || !isExportedByExtendLM(this.app.metadataCache.getFileCache(file)?.frontmatter)) : sendable;
    const skipped = sendable.length - wanted.length;
    if (wanted.length === 0) {
      new Notice(t(sendable.length > 0 ? "send_only_exported" : "send_no_notes"));
      return;
    }
    try {
      const notebook = await this.currentNotebook();
      const name = notebookLabel(notebook, t("notebook_untitled"));
      const items = wanted.map((file) => this.itemFor(file));
      const report = await this.sendWithProgress(notebook, items, kind, picked);
      this.showSendResult(report, name, items, skipped, kind);
    } catch (error) {
      this.report(error);
    }
  }

  /** Combine the batch question and the replacement warning. A retry after sign-in can reuse the
   * answer only for the same sources. Chat normally sends its attachments without a batch question. */
  private sendConfirmation(notebook: SavedNotebook, count: number, kind: SendKind | "chat", picked = false) {
    const name = notebookLabel(notebook, t("notebook_untitled"));
    let approved: ReadonlyMap<string, string> | undefined;
    return async (replacements: ReadonlyMap<string, string>): Promise<boolean> => {
      if (approved && [...replacements.keys()].every((id) => approved?.has(id))) return true;
      if ((kind === "chat" || picked) && !replacements.size) return true;
      const replacing = replacements.size > 0;
      const accepted = await confirm(this.app, {
        title: replacing ? tCount("send_replace_title", replacements.size, { notebook: name }) : t("send_confirm_title"),
        text: replacing
          ? tCount("send_replace", count)
          : t(kind === "note" ? "send_confirm_text_notes" : "send_confirm_text", { count, notebook: name }),
        items: [...replacements.values()],
        confirmLabel: t(replacing ? "send_replace_button" : "send_confirm_button"),
      });
      if (accepted) approved = replacements;
      return accepted;
    };
  }

  private async sendWithProgress(notebook: SavedNotebook, items: NoteItem[], kind: SendKind, picked = false): Promise<SendReport> {
    const abort = new AbortController();
    const confirmSend = this.sendConfirmation(notebook, items.length, kind, picked);
    const progress: { notice?: Notice; label?: HTMLElement } = {};
    // The Sources tab says that files are on their way, and can stop them.
    const run = this.beginImport(notebookLabel(notebook, t("notebook_untitled")), items.length, () => abort.abort());
    try {
      return await this.withAccess(async () => {
        const report = await this.sync.send(await this.target(notebook), items, {
          kind,
          confirmSend,
          signal: abort.signal,
          onProgress: (index, total, title) => {
            if (total > 1 && !progress.notice) {
              const fragment = createFragment();
              progress.label = fragment.createSpan();
              fragment.createEl("button", { text: t("common_cancel"), cls: "extendlm-notice-cancel" }).addEventListener("click", () => abort.abort());
              progress.notice = new Notice(fragment, 0);
            }
            const text = t("send_progress", { index, total, title });
            progress.label?.setText(text);
            this.setActivity(text);
            this.importProgress(run, index, total, title);
          },
        });
        // Signing in or approving is asked for once by withAccess, which then runs this again; what went
        // through already counts as unchanged.
        const stopped = report.stoppedBy;
        if (stopped && (stopped.kind === "sign_in_required" || stopped.kind === "more_access_required")) throw stopped;
        return report;
      });
    } finally {
      this.endImport(run);
      progress.notice?.hide();
      this.setActivity(null);
      this.sourcesCache = null;
    }
  }

  private showSendResult(report: SendReport, notebook: string, items: NoteItem[], skipped: number, kind: SendKind): void {
    const asNote = kind === "note";
    if (report.stoppedBy) this.noteProblem(report.stoppedBy);
    const first = items[0];
    if (items.length === 1 && first && skipped === 0) {
      const problem = report.stoppedBy ?? report.failed[0]?.error;
      if (problem) {
        this.report(problem);
        return;
      }
      const key: MessageKey = report.added
        ? asNote ? "note_one_added" : "send_one_added"
        : report.updated
          ? asNote ? "note_one_updated" : "send_one_updated"
          : asNote ? "note_one_unchanged" : "send_one_unchanged";
      new Notice(t(key, { title: first.title, notebook }));
      this.refreshViews("sources");
      return;
    }
    const lines = [t(asNote ? "note_summary" : "send_summary", { notebook, added: report.added, updated: report.updated, unchanged: report.unchanged })];
    const failure = report.failed[0];
    if (failure) lines.push(t("send_summary_failed", { count: report.failed.length, reason: explainError(failure.error) }));
    if (skipped > 0) lines.push(t("send_summary_skipped", { count: skipped }));
    if (report.stoppedBy) lines.push(t("send_stopped", { reason: explainError(report.stoppedBy) }));
    new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
    this.refreshViews("sources");
  }

  /** Sends selected text as its own source or note. It is not remembered, so sending it again adds it again. */
  async sendSelection(selection: string, file: TFile | null, kind: SendKind = "source"): Promise<void> {
    if (!selection.trim()) {
      new Notice(t("send_no_selection"));
      return;
    }
    try {
      const notebook = await this.currentNotebook();
      const title = t("send_selection_title", { title: file?.basename ?? this.manifest.name });
      const text = noteToSourceText(file?.path ?? title, selection);
      if (kind === "note") {
        if (text.length > NOTE_MAX_CHARS) throw new McpError("tool", "note_too_long", { code: "note_too_long" });
        await this.withAccess(async () => this.api.createNote(await this.target(notebook), title, text));
      } else {
        await this.withAccess(async () => this.sync.addSource(await this.target(notebook), title, text));
        await this.saveSettings();
      }
      this.sourcesCache = null;
      new Notice(t(kind === "note" ? "note_one_added" : "send_one_added", { title, notebook: notebookLabel(notebook, t("notebook_untitled")) }));
      this.refreshViews("sources");
    } catch (error) {
      this.report(error);
    }
  }

  // Asking

  async askNotebook(question: string, conversationFor: (notebookId: string) => string | undefined, options: AskOptions): Promise<AskResult> {
    const notebook = await this.currentNotebook();
    const items = options.files.map((file) => this.itemFor(file));
    const confirmSend = this.sendConfirmation(notebook, items.length, "chat");
    return this.withAccess(async () => {
      const target = await this.target(notebook);
      const added: string[] = [];
      if (items.length) {
        const report = await this.sync.send(target, items, {
          signal: options.signal,
          confirmSend,
          stopOnFailure: true,
          onProgress: (_index, _total, title) => options.onStatus(t("chat_updating_note", { title })),
        });
        if (report.added || report.updated) this.sourcesCache = null;
        const problem = report.stoppedBy ?? report.failed[0]?.error;
        if (problem) throw problem instanceof Error ? problem : new Error(describeError(problem));
        added.push(...Object.values(report.ids));
      }
      if (options.signal.aborted) throw new McpError("cancelled", "Question cancelled");
      // Only a notebook with sources switched off needs its question limited; that costs reading the list.
      let sourceIds: string[] | undefined;
      if ((this.settings.disabledSources[notebook.id] ?? []).length > 0) {
        sourceIds = [...new Set([...(await this.enabledSourceIds(false)), ...added])];
        if (sourceIds.length === 0) throw new McpError("tool", "all_sources_off", { code: "all_sources_off" });
      }
      options.onStatus(t("chat_thinking"));
      const answer = await this.api.ask(target, question, conversationFor(notebook.id), { signal: options.signal, sourceIds });
      const titles = answer.citations.length > 0 ? new Map((await this.sources()).map((source) => [source.id, source.title])) : new Map<string, string>();
      return { notebookId: notebook.id, answer, titles };
    });
  }

  /** The chat kept for a notebook; empty when nothing is kept. */
  savedChat(notebookId: string): SavedChat {
    return this.settings.keepChat ? (this.settings.chats[notebookId] ?? { turns: [] }) : { turns: [] };
  }

  async rememberTurn(notebookId: string, conversationId: string | undefined, turn: SavedTurn): Promise<void> {
    if (!this.settings.keepChat) return;
    const chat = (this.settings.chats[notebookId] ??= { turns: [] });
    chat.conversationId = conversationId;
    chat.turns.push(turn);
    if (chat.turns.length > MAX_SAVED_TURNS) chat.turns.splice(0, chat.turns.length - MAX_SAVED_TURNS);
    await this.saveSettings();
  }

  async forgetChat(notebookId: string): Promise<void> {
    if (!this.settings.chats[notebookId]) return;
    delete this.settings.chats[notebookId];
    await this.saveSettings();
  }

  /**
   * The notebook's latest conversation in Gemini Notebook, the one the browser shows, as turns the sidebar
   * can show. A question that names its id continues it.
   */
  async notebookChat(keep = MAX_SAVED_TURNS): Promise<{ notebookId: string; conversationId: string | undefined; turns: SavedTurn[] }> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => {
      const chat = await this.api.lastChat(await this.target(notebook), keep);
      // Source names are only needed when something is cited; that costs reading the source list.
      const cited = chat.turns.some((turn) => turn.citations.length > 0);
      const titles = cited ? new Map((await this.sources()).map((source) => [source.id, source.title])) : new Map<string, string>();
      const turns = chat.turns.map((turn) => toSavedTurn(turn.question, turn, titles, (id) => citationId(this.settings.sent, notebook.id, id)));
      return { notebookId: notebook.id, conversationId: chat.conversationId, turns };
    });
  }

  /** Keeps a conversation loaded from Gemini Notebook in place of the one kept for the notebook. */
  async replaceChat(notebookId: string, conversationId: string | undefined, turns: readonly SavedTurn[]): Promise<void> {
    if (!this.settings.keepChat) return;
    this.settings.chats[notebookId] = { conversationId, turns: turns.slice(-MAX_SAVED_TURNS) };
    await this.saveSettings();
  }

  /**
   * Writes a conversation, or the one question and answer that `name` names the note after, into a new note,
   * opens it in a new tab and returns its path. The entire chat always asks where it goes, starting with the
   * folder remembered for saved chats; one question and answer goes to that folder without a question, and
   * asks when none is remembered. Null when the user backs out.
   */
  async saveChat(turns: readonly SavedTurn[], name?: string, conversationId?: string): Promise<string | null> {
    const notebook = await this.currentNotebook();
    // The entire chat of a conversation that Gemini Notebook knows can be kept in sync; one answer cannot.
    const entire = name === undefined && conversationId !== undefined;
    const remembered = rememberedFolder(this.settings.chatFolder);
    let folder = remembered;
    // The entire chat always asks: its dialog is also where auto sync is turned on and off, and it starts with
    // the remembered folder. One question and its answer go to a remembered folder without a question.
    if (name === undefined || folder === null) {
      const choice = await chooseFolder(this.app, {
        title: t(name === undefined ? "command_save_chat" : "chat_save_turn_tip"),
        folder: remembered ?? this.openFolder(),
        folderDesc: t("chat_save_folder_desc"),
        rememberDesc: t("chat_save_remember_desc"),
        remembered: remembered !== null,
        // Where the note goes, and next to it whether it is kept in sync afterwards: that switch counts at once.
        more: entire ? (container) => renderChatSyncRow(container, this, { saving: true }) : undefined,
      });
      if (!choice) return null;
      folder = choice.folder;
      // The folder is remembered as the switch was left: switched off, a remembered one is forgotten.
      const setting = rememberedAfter(folder, choice.remember);
      if (setting !== this.settings.chatFolder) {
        this.settings.chatFolder = setting;
        await this.saveSettings();
      }
    }
    const now = new Date();
    const two = (value: number): string => String(value).padStart(2, "0");
    const date = now.getFullYear() + "-" + two(now.getMonth() + 1) + "-" + two(now.getDate());
    const title = notebook.title || t("notebook_untitled");
    const content = chatMarkdown(t("chat_note_intro", { notebook: title, date }), turns, this.chatLinks(notebook.id, folder ? folder + "/chat.md" : "chat.md"));
    const created = await noteFiles(this.app.vault).create(folder, name?.trim() || t("chat_note_name", { notebook: title, date }), content);
    // Only the chat note that was saved last is kept in sync: this one takes the place of the one before.
    if (entire && conversationId !== undefined && this.settings.chatSync) {
      this.settings.chatNote = { path: created.path, notebookId: notebook.id, authUserId: notebook.authUserId, conversationId, turns: turns.length };
      await this.saveSettings();
      this.chatSyncChanged();
    }
    const file = this.app.vault.getFileByPath(created.path);
    if (file) await this.app.workspace.getLeaf("tab").openFile(file);
    return created.path;
  }

  /** The vault links of a citation whose source came from this vault, as they are written in a note at `from`. */
  private chatLinks(notebookId: string, from: string): (citation: SavedTurn["citations"][number]) => string | null {
    const { sent, sentNotes } = this.settings;
    return (citation) => {
      const links = new Set<string>();
      for (const id of citation.sourceIds ?? []) {
        const path = linkedPath(sent, notebookId, id) ?? linkedPath(sentNotes, notebookId, id);
        const file = path ? this.app.vault.getFileByPath(path) : null;
        if (file) links.add(this.app.fileManager.generateMarkdownLink(file, from).replace(/^!/, ""));
      }
      return links.size > 0 ? [...links].join(", ") : null;
    };
  }

  // Chat auto sync

  /**
   * Brings the chat up to date from Gemini Notebook: the conversation the sidebar shows, and the chat note
   * that was saved last. It runs every 15 minutes and from "Sync now". The timer says nothing, asks nothing,
   * and gives up quietly while the browser is away. A second call waits for the one that is running.
   */
  syncChat(asked = false): Promise<void> {
    this.chatSyncing ??= this.syncChatNow(asked).finally(() => {
      this.chatSyncing = null;
    });
    return this.chatSyncing;
  }

  private async syncChatNow(asked: boolean): Promise<void> {
    if (!asked && !this.settings.chatSync) return;
    try {
      if (!this.session.isSignedIn()) {
        if (asked) throw new McpError("sign_in_required", "Not signed in");
        return;
      }
      const lastChat = (notebook: { id: string; authUserId: string }, keep: number): Promise<NotebookChat> => {
        const read = async (): Promise<NotebookChat> => this.api.lastChat(await this.target(notebook), keep);
        // Only a click may lead to a question about more access.
        return asked ? this.withAccess(read) : read();
      };
      let said = false;
      let added = 0;
      let read: { notebookId: string; chat: NotebookChat } | null = null;
      const note = this.settings.chatNote;
      if (note) {
        const file = this.app.vault.getFileByPath(note.path);
        if (!file) {
          // The note was deleted: there is nothing to keep in sync, and it is not made again.
          delete this.settings.chatNote;
          await this.saveSettings();
          this.chatSyncChanged();
          if (asked) new Notice(t("chat_sync_gone", { path: note.path }), SUMMARY_NOTICE_MS);
          said = true;
        } else {
          const notebook = { id: note.notebookId, authUserId: note.authUserId };
          const chat = await lastChat(notebook, CHAT_TURNS);
          read = { notebookId: note.notebookId, chat };
          if (chat.conversationId !== note.conversationId) {
            // A new chat was started in Gemini Notebook: the note keeps the conversation it was saved from.
            if (asked) new Notice(t("chat_sync_other"), SUMMARY_NOTICE_MS);
            said = true;
          } else {
            added = await this.addToChatNote(note, file, chat.turns);
          }
        }
      }
      // The sidebar: the same conversation, when it went on in the browser.
      const shown = this.settings.notebook;
      const views = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE).flatMap((leaf) => (leaf.view instanceof ChatView ? [leaf.view] : []));
      const following = shown ? views.filter((view) => view.followsConversation(shown.id)) : [];
      if (shown && following.length > 0) {
        const chat = read?.notebookId === shown.id ? read.chat : await lastChat(shown, MAX_SAVED_TURNS);
        const newest = chat.turns.slice(-MAX_SAVED_TURNS);
        if (following.some((view) => view.goesOnAfter(chat.conversationId, newest))) {
          const turns = await this.chatTurns(shown, newest);
          for (const view of following) await view.follow({ notebookId: shown.id, conversationId: chat.conversationId, turns });
        }
      }
      if (asked && !said) new Notice(added > 0 && note ? tCount("chat_synced", added, { path: note.path }) : t("chat_sync_same"), SUMMARY_NOTICE_MS);
    } catch (error) {
      if (asked) this.report(error);
      else this.noteProblem(error);
    }
  }

  /** Turns as the sidebar and a chat note hold them, with the names of the cited sources. */
  private async chatTurns(notebook: { id: string; authUserId: string }, turns: readonly ChatTurn[]): Promise<SavedTurn[]> {
    let titles = new Map<string, string>();
    // Source names are only needed when something is cited; that costs reading the source list.
    if (turns.some((turn) => turn.citations.length > 0)) {
      const cached = this.sourcesCache;
      const sources = cached && cached.notebookId === notebook.id && Date.now() - cached.at < SOURCES_CACHE_MS ? cached.sources : await this.api.sources(await this.target(notebook));
      titles = new Map(sources.map((source) => [source.id, source.title]));
    }
    return turns.map((turn) => toSavedTurn(turn.question, turn, titles, (id) => citationId(this.settings.sent, notebook.id, id)));
  }

  /** The editor that has the note open for editing: what is typed there may not be on disk yet. */
  private editorOf(file: TFile): Editor | null {
    const editors: Editor[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path && leaf.view.getMode() === "source") editors.push(leaf.view.editor);
    });
    return editors[0] ?? null;
  }

  /**
   * Adds the turns the chat note does not have yet to its end, and returns how many. Nothing else in the note
   * is touched, so what the user wrote into it stays.
   */
  private async addToChatNote(note: SyncedChatNote, file: TFile, turns: readonly ChatTurn[]): Promise<number> {
    const notebook = { id: note.notebookId, authUserId: note.authUserId };
    const editor = this.editorOf(file);
    const text = editor ? editor.getValue() : await this.app.vault.read(file);
    const plain = turns.map((turn) => toSavedTurn(turn.question, turn, new Map<string, string>(), (id) => id));
    const missing = turnsToAdd(text, plain, note.turns).length;
    if (missing > 0) {
      const added = await this.chatTurns(notebook, turns.slice(turns.length - missing));
      const blocks = added.map((turn) => chatTurnMarkdown(turn, this.chatLinks(note.notebookId, file.path)));
      if (editor) {
        const last = editor.lastLine();
        editor.replaceRange(addedText(editor.getValue(), blocks), { line: last, ch: editor.getLine(last).length });
      } else {
        await this.app.vault.append(file, addedText(text, blocks));
      }
    }
    if (note.turns !== turns.length) {
      note.turns = turns.length;
      await this.saveSettings();
    }
    return missing;
  }

  // Limits

  private async accountOf(authUserId: string): Promise<Account> {
    const accounts = await this.accounts();
    const account = accounts.find((candidate) => candidate.authUserId === authUserId);
    if (!account) {
      this.accountsCache = null;
      const code = accounts.length === 0 ? "extension_disconnected" : "notebook_user_not_found";
      throw new McpError("tool", code, { code });
    }
    return account;
  }

  /** What the account's plan allows, read at most every ten minutes. */
  private async accountLimits(authUserId: string): Promise<NotebookLimits> {
    const cached = this.limitsCache.get(authUserId);
    if (cached && Date.now() - cached.at < LIMITS_CACHE_MS) return cached.limits;
    const limits = await this.api.limits(await this.accountOf(authUserId));
    this.limitsCache.set(authUserId, { at: Date.now(), limits });
    return limits;
  }

  /** The gauge at the top of the sidebar: the plan's limits and the account's usage. */
  showLimits(): void {
    showLimitsDialog(this.app, this);
  }

  /** What the limits dialog shows, read now. */
  async readLimits(): Promise<LimitsReading> {
    const notebook = this.settings.notebook;
    const authUserId = notebook?.authUserId ?? this.settings.accountId;
    if (authUserId === undefined) throw new McpError("cancelled", "No account chosen");
    return this.withAccess(async () => {
      const account = await this.accountOf(authUserId);
      this.limitsCache.delete(authUserId);
      const limits = await this.accountLimits(authUserId);
      // The meter is an extra: without a reading the limits are shown all the same.
      const usage = await this.api.usage(account).catch(() => null);
      const sources = notebook ? (await this.api.sources(await this.target(notebook))).filter((source) => source.kind === "source").length : undefined;
      // How many notebooks the account has: the list the selector shows, read now when it is not at hand.
      let listed = this.notebooksCache.get(authUserId);
      if (!listed || Date.now() - listed.at >= NOTEBOOKS_CACHE_MS) {
        listed = { at: Date.now(), notebooks: await this.api.notebooks(account) };
        this.notebooksCache.set(authUserId, listed);
      }
      return { notebook: notebook ? notebookLabel(notebook, t("notebook_untitled")) : undefined, sources, notebooks: listed.notebooks.length, limits, usage };
    });
  }

  // The folders that are watched

  /**
   * The files of a folder that can be sources. What came out of a notebook, and what the plugin itself wrote
   * there, is left out: sending it would copy the notebook into itself.
   */
  private watchable(folder: string): TFile[] {
    const own = new Set<string>(this.settings.jobs.flatMap((job) => (job.path ? [job.path] : [])));
    if (this.settings.chatNote) own.add(this.settings.chatNote.path);
    return this.app.vault.getFiles().filter((file) => {
      if (!inFolder(file.path, folder) || !isSendable(file) || own.has(file.path)) return false;
      return !(isNote(file) && isExportedByExtendLM(this.app.metadataCache.getFileCache(file)?.frontmatter));
    });
  }

  private watchPlanNow(watch: Pick<WatchedFolder, "folder" | "failed" | "notebookId">, all: boolean): { files: TFile[]; plan: WatchPlan } {
    const files = this.watchable(watch.folder);
    const sent = this.settings.sent[watch.notebookId] ?? {};
    const seen = files.map((file): WatchFile => ({ path: file.path, mtime: file.stat.mtime, size: file.stat.size, note: file.extension === "md" }));
    // What is in a folder when it is added is whole already: only what comes later is given time.
    return { files, plan: watchPlan(seen, watch, (path) => sent[path] !== undefined, Date.now(), all ? { note: 0, file: 0 } : this.watchSettle) };
  }

  /** How many files of a folder the notebook in use does not have yet: what watching the folder sends first. */
  newInFolder(folder: string): number | null {
    const notebook = this.settings.notebook;
    const path = folder ? normalizePath(folder) : "";
    if (!notebook || !path || path === "/" || !this.app.vault.getFolderByPath(path)) return null;
    return this.watchPlanNow({ folder: path, notebookId: notebook.id }, true).plan.due.length;
  }

  /** The watched folders and what each holds that is not sent yet, for their dialog. */
  watchStates(): { watch: WatchedFolder; due: number; waiting: number; failed: number }[] {
    return this.settings.watches.map((watch) => {
      const { plan } = this.watchPlanNow(watch, false);
      return { watch, due: plan.due.length, waiting: plan.waiting, failed: plan.failed };
    });
  }

  /** How many sources the notebook in use has, and how many its plan allows. */
  async sourceRoom(): Promise<{ count: number; limit?: number }> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => {
      const count = (await this.api.sources(await this.target(notebook))).filter((source) => source.kind === "source").length;
      const limit = (await this.accountLimits(notebook.authUserId).catch((): NotebookLimits => ({}))).sourceLimit;
      return { count, limit };
    });
  }

  /** The folder a dialog starts with: the one of the open note. */
  startFolder(): string {
    return this.openFolder();
  }

  /** The dialog that imports a folder into the notebook in use, once or with auto sync. */
  showImportFolder(): void {
    showImportFolderDialog(this.app, this);
  }

  /** The dialog that lists the folders that are kept in sync. */
  showSyncedFolders(): void {
    showSyncedFoldersDialog(this.app, this);
  }

  /** Whether the folder is kept in sync with the notebook in use. */
  isSyncedFolder(folder: string): boolean {
    const notebook = this.settings.notebook;
    const path = folder.trim() ? normalizePath(folder) : "";
    return notebook !== undefined && this.settings.watches.some((watch) => sameWatch(watch, { folder: path, notebookId: notebook.id }));
  }

  /**
   * Imports a folder into the notebook in use: its files that the notebook does not have yet are sent as
   * sources now. With auto sync the folder is kept in sync: files that are added to it later follow by
   * themselves. Says whether there was anything to do.
   */
  async importFolder(folder: string, autoSync: boolean): Promise<boolean> {
    const path = folder.trim() ? normalizePath(folder) : "";
    if (!path || path === "/" || !this.app.vault.getFolderByPath(path)) {
      new Notice(t("watch_pick_folder"));
      return false;
    }
    const notebook = await this.currentNotebook();
    const title = notebookLabel(notebook, t("notebook_untitled"));
    const watch: WatchedFolder = { folder: path, notebookId: notebook.id, authUserId: notebook.authUserId, notebookTitle: title, failed: {} };
    const synced = this.settings.watches.find((other) => sameWatch(other, watch));
    if (!autoSync && !synced && this.watchPlanNow(watch, true).plan.due.length === 0) {
      new Notice(t("watch_now_none"));
      return false;
    }
    if (autoSync && !synced) {
      this.settings.watches.push(watch);
      await this.saveSettings();
      this.refreshViews();
      new Notice(t("watch_started", { folder: path, notebook: title }));
    }
    // What the folder holds now goes at once, whether or not the folder is kept in sync afterwards.
    void this.syncWatchedFolders(true, synced ?? watch);
    return true;
  }

  /** Stops keeping a folder in sync. The sources that were sent stay in the notebook. */
  async stopWatching(watch: WatchedFolder): Promise<void> {
    const at = this.settings.watches.indexOf(watch);
    if (at < 0) return;
    this.settings.watches.splice(at, 1);
    await this.saveSettings();
    this.refreshViews();
    new Notice(t("watch_stopped", { folder: watch.folder }));
  }

  /**
   * Sends the files of the synced folders that their notebooks do not have yet, as many as each notebook has
   * room for. It runs by itself when something happened in a folder, and from "Sync now". By itself it asks
   * nothing, and gives up quietly while the browser is away; a look that finds another one running leaves it
   * at that. `imported` is a folder that is being imported: what it holds is whole and goes at once, to its
   * end, and when the folder is not kept in sync it is the only one that is looked at.
   */
  syncWatchedFolders(asked = false, imported?: WatchedFolder): Promise<void> {
    const running = this.watchRun;
    if (running && !asked && !imported) return running;
    // A click waits for the look that is running, and then has its own.
    const run: Promise<void> = (running ?? Promise.resolve()).then(() => this.syncWatchedFoldersNow(asked, imported)).finally(() => {
      if (this.watchRun === run) this.watchRun = null;
    });
    this.watchRun = run;
    return run;
  }

  private async syncWatchedFoldersNow(asked: boolean, imported: WatchedFolder | undefined): Promise<void> {
    const once = imported !== undefined && !this.settings.watches.includes(imported);
    const folders = once && imported ? [imported] : [...this.settings.watches];
    if (folders.length === 0) return;
    try {
      if (!this.session.isSignedIn()) {
        if (asked) throw new McpError("sign_in_required", "Not signed in");
        return;
      }
      if (!once) this.watchDirty = false;
      let waiting = 0;
      let said = false;
      // The sources of a notebook are counted once, for all the folders that go to it.
      const counts = new Map<string, number>();
      let stopped = false;
      for (const watch of folders) {
        const whole = watch === imported;
        // What is sent shows in the Sources tab while it goes, and can be stopped there.
        const sending: FolderSending = { abort: new AbortController(), run: null, sent: 0 };
        try {
          let run = await this.syncWatchedFolder(watch, asked, whole, counts, sending);
          said ||= run.said;
          // A folder that is being imported goes to its end, not a batch at each look.
          while (whole && run.added > 0 && run.left > 0 && !sending.abort.signal.aborted) {
            run = await this.syncWatchedFolder(watch, asked, whole, counts, sending);
            said ||= run.said;
          }
          waiting += run.waiting;
        } finally {
          if (sending.run) this.endImport(sending.run);
        }
        // Stopped: the folders that follow wait for the next look.
        stopped = sending.abort.signal.aborted;
        if (stopped) break;
      }
      if (!once) this.watchWaiting = waiting;
      if (asked && !said && !stopped) new Notice(waiting > 0 ? tCount("watch_state_waiting", waiting) : t(once ? "watch_now_none" : "watch_all_idle"));
    } catch (error) {
      if (isMcpError(error) && error.kind === "cancelled") {
        // Stopped: what went through is in the notebook, and the rest stays where it is.
        this.sourcesCache = null;
        this.refreshViews("sources");
      } else if (asked) {
        this.report(error);
      } else {
        // The browser is away, or the server: the folders are looked at again later, not every half minute.
        this.noteProblem(error);
        this.watchDirty = true;
        this.watchRetryAt = Date.now() + WATCH_RETRY_MS;
      }
    }
  }

  /**
   * One folder's turn: a batch of its new files. Says how many were added, how many are left for the next
   * turn, how many still wait to be whole, and whether a notice was shown.
   */
  private async syncWatchedFolder(watch: WatchedFolder, asked: boolean, all: boolean, counts: Map<string, number>, sending: FolderSending): Promise<{ waiting: number; said: boolean; added: number; left: number }> {
    if (!this.app.vault.getFolderByPath(watch.folder)) {
      // The folder was deleted: there is nothing left to keep in sync.
      this.settings.watches = this.settings.watches.filter((other) => other !== watch);
      await this.saveSettings();
      this.refreshViews();
      new Notice(t("watch_folder_gone", { folder: watch.folder }), SUMMARY_NOTICE_MS);
      return { waiting: 0, said: true, added: 0, left: 0 };
    }
    const { files, plan } = this.watchPlanNow(watch, all);
    if (plan.due.length === 0) return { waiting: plan.waiting, said: false, added: 0, left: 0 };
    const byPath = new Map(files.map((file) => [file.path, file]));
    const notebook = { id: watch.notebookId, authUserId: watch.authUserId };
    const send = async (): Promise<{ limit: number | undefined; batch: WatchFile[]; report: SendReport | null }> => {
      const target = await this.target(notebook);
      // Without a known limit Gemini Notebook itself refuses what does not fit.
      const limit = (await this.accountLimits(watch.authUserId).catch((): NotebookLimits => ({}))).sourceLimit;
      const count = counts.get(watch.notebookId) ?? (await this.api.sources(target)).filter((source) => source.kind === "source").length;
      counts.set(watch.notebookId, count);
      const batch = plan.due.slice(0, fitting(plan.due.length, count, limit));
      if (batch.length === 0) return { limit, batch, report: null };
      const items = batch.flatMap((item) => {
        const file = byPath.get(item.path);
        return file ? [this.itemFor(file)] : [];
      });
      const run = (sending.run ??= this.beginImport(watch.notebookTitle || t("notebook_untitled"), plan.due.length, () => sending.abort.abort(), watch.folder));
      const before = sending.sent;
      const whole = run.total;
      // A file that was never sent replaces nothing, so there is nothing to ask.
      const report = await this.sync.send(target, items, {
        kind: "source",
        signal: sending.abort.signal,
        onProgress: (index, _total, title) => this.importProgress(run, before + index, whole, title),
      });
      sending.sent += batch.length;
      counts.set(watch.notebookId, count + report.added);
      return { limit, batch, report };
    };
    // Only a click may lead to a question about more access.
    const { limit, batch, report } = asked ? await this.withAccess(send) : await send();
    const names = { folder: watch.folder, notebook: watch.notebookTitle || t("notebook_untitled") };
    if (!report) {
      // The notebook is full: said once, and whenever it is asked for.
      const say = !watch.full || asked;
      if (say) new Notice(t("watch_full", { ...names, limit: limit ?? 0 }), SUMMARY_NOTICE_MS);
      if (!watch.full) {
        watch.full = true;
        await this.saveSettings();
      }
      return { waiting: plan.waiting, said: say, added: 0, left: plan.due.length };
    }
    // A file that could not be sent is left alone until it changes.
    const failedTitles = new Set(report.failed.map((item) => item.title));
    const failed = (watch.failed ??= {});
    for (const item of batch) {
      const file = byPath.get(item.path);
      if (file && report.ids[item.path] === undefined && failedTitles.has(file.basename)) failed[item.path] = item.mtime;
    }
    if (report.added > 0) watch.full = false;
    await this.saveSettings();
    if (report.added > 0) new Notice(tCount("watch_sent", report.added, names), SUMMARY_NOTICE_MS);
    const failure = report.failed[0];
    if (failure) new Notice(tCount("watch_failed", report.failed.length, { ...names, reason: explainError(failure.error) }), SUMMARY_NOTICE_MS);
    if (report.stoppedBy) throw report.stoppedBy;
    // What did not fit into this turn goes with the next one.
    const left = plan.due.length - batch.length;
    if (left > 0 && this.settings.watches.includes(watch) && !sending.abort.signal.aborted) this.watchDirty = true;
    if (report.added > 0) {
      this.sourcesCache = null;
      this.refreshViews("sources");
    }
    return { waiting: plan.waiting, said: report.added > 0 || failure !== undefined, added: report.added, left };
  }

  // Studio

  /** The language Studio items are made in: the setting, or Obsidian's own language. */
  /** The languages Gemini Notebook offers for Studio items; with a kind and its choices, the ones that kind takes. */
  studioLanguages(kind?: StudioKind, chosen?: Readonly<Record<string, string>>): StudioLanguage[] {
    return languagesFor(this.remoteStudio, kind, chosen);
  }

  /**
   * The language the Generate dialog starts at: the one that was used last, or else Obsidian's language, as
   * Gemini Notebook's list writes it ("zh" is "zh-CN" there). A language the list lacks is sent as it is.
   */
  outputLanguage(): string {
    const chosen = this.settings.outputLanguage.trim();
    const code = LANGUAGE_CODE.test(chosen) ? chosen : getLanguage();
    return matchLanguage(this.studioLanguages(), code) ?? code;
  }

  /** Where Studio files go unless told otherwise: the setting, or the folder of the open note. */
  /** The text Gemini Notebook holds for a source, or for a note listed with the sources. */
  async sourceText(id: string): Promise<SourceText> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => this.api.sourceText(await this.target(notebook), id));
  }

  /** The vault file a source or a note of the chosen notebook came from, when it is still there. */
  vaultFileOf(id: string): TFile | null {
    const notebookId = this.settings.notebook?.id;
    if (notebookId === undefined) return null;
    const path = linkedPath(this.settings.sent, notebookId, id) ?? linkedPath(this.settings.sentNotes, notebookId, id);
    return path ? this.app.vault.getFileByPath(path) : null;
  }

  /**
   * Downloads a source's text as a Markdown file, outside the vault: Obsidian asks where to put it. The file
   * is what "Save to vault as a note" writes, properties included.
   */
  async downloadSource(source: Pick<NotebookSource, "id" | "title" | "kind">, known?: SourceText): Promise<void> {
    const shown = source.title || t("notebook_untitled");
    this.setActivity(t("studio_saving", { title: shown }));
    try {
      const text = known ?? (await this.sourceText(source.id));
      const title = text.title || shown;
      const content = itemDocument({ id: source.id, kind: source.kind, title, content: text.content, url: text.url });
      // A link to the text with a file name: the app saves it like any download.
      const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
      const link = activeDocument.body.createEl("a", { href: url, attr: { download: safeFileName(title) + ".md" } });
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_MS);
    } finally {
      this.setActivity(null);
    }
  }

  /**
   * Saves a source's text into the vault as a note and opens it; returns its path. The folder is the one
   * remembered for saved sources, else the user is asked; null when they back out.
   */
  async saveSource(source: Pick<NotebookSource, "id" | "title" | "kind">, known?: SourceText): Promise<string | null> {
    await this.currentNotebook();
    let folder = rememberedFolder(this.settings.sourceFolder);
    if (folder === null) {
      const choice = await chooseFolder(this.app, { title: t("source_save"), folder: this.openFolder(), folderDesc: t("source_save_folder_desc"), rememberDesc: t("source_save_remember_desc") });
      if (!choice) return null;
      folder = choice.folder;
      if (choice.remember) {
        this.settings.sourceFolder = folderSetting(folder, false);
        await this.saveSettings();
      }
    }
    const shown = source.title || t("notebook_untitled");
    this.setActivity(t("studio_saving", { title: shown }));
    try {
      const text = known ?? (await this.sourceText(source.id));
      const title = text.title || shown;
      const created = await noteFiles(this.app.vault).create(folder, title, itemDocument({ id: source.id, kind: source.kind, title, content: text.content, url: text.url }));
      new Notice(t("studio_saved", { title, path: created.path }));
      const file = this.app.vault.getFileByPath(created.path);
      if (file) await this.app.workspace.getLeaf("tab").openFile(file);
      return created.path;
    } finally {
      this.setActivity(null);
    }
  }

  /** Whether a failure would fail every item that follows too (signed out, browser gone, no network). */
  private stopsEverything(error: unknown): boolean {
    return isConnectionProblem(error) || (isMcpError(error) && (error.kind === "sign_in_required" || error.kind === "more_access_required" || error.kind === "network" || error.kind === "cancelled"));
  }

  /**
   * Saves several of the notebook's sources into a vault folder, each as a note with the source's text. A
   * source that the folder already holds is left as it is; what came from this vault is not offered.
   */
  async importSources(view?: { type: string; order: string }): Promise<void> {
    if (this.notesBusy) {
      new Notice(t("notes_busy"));
      return;
    }
    this.notesBusy = true;
    const label = t("sources_import");
    const progress = new Notice(label + "…", 0);
    try {
      const notebook = await this.currentNotebook();
      const name = notebookLabel(notebook, t("notebook_untitled"));
      const sources = (await this.sources(true)).filter((source) => source.kind === "source" && source.ready && !this.vaultFileOf(source.id));
      if (sources.length === 0) {
        new Notice(t("sources_import_none"));
        return;
      }
      const items = sources.map((source) => ({ id: source.id, title: source.title, type: sourceTypeKey(source), date: source.createdAt }));
      const choice = await chooseImports(this.app, name, items, rememberedFolder(this.settings.sourceFolder) ?? this.openFolder(), {
        title: label,
        desc: t("sources_import_desc", { notebook: name }),
        choose: t("sources_import_choose"),
        selected: (count) => t("sources_import_selected", { count }),
        // The sources are saved into the vault: the button says so.
        button: t("common_save"),
        // The dialog can be narrowed to one type of source and sorted, like the list it was opened from.
        typeLabel: sourceTypeLabel,
        typeTip: t("sources_filter_tip"),
        view,
      });
      if (!choice) return;
      // A source is known in the folder by the id in its note's properties.
      const folder = choice.folder ? normalizePath(choice.folder) : "";
      const held = new Set<unknown>();
      for (const file of this.app.vault.getMarkdownFiles()) {
        if ((file.parent?.isRoot() ? "" : file.parent?.path) === folder) held.add(this.app.metadataCache.getFileCache(file)?.frontmatter?.notebooklm_id);
      }
      const titles = new Map(sources.map((source) => [source.id, source.title]));
      let saved = 0;
      let skipped = 0;
      let failed = 0;
      for (const id of choice.ids) {
        progress.setMessage(label + " · " + (saved + skipped + failed + 1) + "/" + choice.ids.length);
        if (held.has(id)) {
          skipped++;
          continue;
        }
        try {
          const text = await this.sourceText(id);
          const title = text.title || titles.get(id) || t("notebook_untitled");
          await noteFiles(this.app.vault).create(folder, title, itemDocument({ id, kind: "source", title, content: text.content, url: text.url }));
          saved++;
        } catch (error) {
          if (this.stopsEverything(error)) throw error;
          failed++;
        }
      }
      const lines = [tCount("sources_imported", saved, { folder: folder || t("studio_vault_root") })];
      if (skipped > 0) lines.push(tCount("sources_import_skipped", skipped));
      if (failed > 0) lines.push(tCount("notebook_save_failed", failed));
      new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
    } catch (error) {
      this.report(error);
    } finally {
      this.notesBusy = false;
      progress.hide();
    }
  }

  /**
   * Saves the whole notebook into the vault as a folder of notes, laid out like the extension's export to
   * Obsidian. Saving again updates what changed and leaves files edited in Obsidian alone.
   */
  async saveNotebook(): Promise<void> {
    if (this.notebookSave) {
      new Notice(t("notebook_save_busy"));
      return;
    }
    const notebook = await this.currentNotebook();
    const name = notebookLabel(notebook, t("notebook_untitled"));
    const choice = await chooseNotebookSave(this.app, name, { folder: this.settings.notebookFolder, include: this.settings.notebookInclude });
    if (!choice || this.notebookSave) return;
    this.settings.notebookFolder = choice.folder;
    this.settings.notebookInclude = choice.include;
    // What was written is kept per folder: the same notebook saved somewhere else is saved there in full.
    const records = (this.settings.notebookSaves[choice.folder.toLowerCase()] ??= {});
    const record = (records[notebook.id] ??= { folder: "", items: {} });
    const takenFolders = new Set(Object.entries(records).flatMap(([id, other]) => (id !== notebook.id && other.folder ? [other.folder.toLowerCase()] : [])));
    const vaultFileOf = (id: string): string | undefined => this.vaultFileOf(id)?.path;

    const controller = new AbortController();
    this.notebookSave = controller;
    // Progress with a way to stop; a click on the notice itself only hides it.
    const shown = createFragment();
    const label = shown.createSpan({ text: t("notebook_save_reading", { notebook: name }) });
    const stop = shown.createEl("button", { cls: "extendlm-notice-button", text: t("notebook_save_stop") });
    stop.addEventListener("click", () => controller.abort());
    const progress = new Notice(shown, 0);
    this.setActivity(t("notebook_save_reading", { notebook: name }));
    try {
      const report = await this.withAccess(async () =>
        saveNotebook({
          reader: this.api,
          target: await this.target(notebook),
          notebook: { id: notebook.id, title: notebook.title, emoji: notebook.emoji },
          baseFolder: choice.folder,
          include: choice.include,
          record,
          takenFolders,
          vault: this.saveVault(),
          vaultFileOf,
          labels: { sources: t("notebook_save_sources"), notes: t("notebook_save_notes"), studio: t("notebook_save_studio"), chat: t("notebook_save_chat") },
          fatal: (error) => this.stopsEverything(error),
          signal: controller.signal,
          onProgress: (done, total) => {
            const text = t("notebook_save_progress", { notebook: name, done, total });
            label.setText(text);
            this.setActivity(text);
          },
        }),
      );
      const lines = [t("notebook_save_summary", { notebook: name, folder: report.folder, written: report.written, updated: report.updated, unchanged: report.unchanged })];
      if (report.linked > 0) lines.push(tCount("notebook_save_linked", report.linked));
      if (report.keptEdited > 0) lines.push(tCount("notebook_save_kept", report.keptEdited));
      if (report.failed > 0) lines.push(tCount("notebook_save_failed", report.failed));
      new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
      const index = this.app.vault.getFileByPath(report.index);
      if (index) await this.app.workspace.getLeaf("tab").openFile(index);
    } catch (error) {
      // What was written so far stays, and the next save goes on from there.
      if (controller.signal.aborted) new Notice(t("notebook_save_stopped", { folder: record.folder || choice.folder || t("studio_vault_root") }), SUMMARY_NOTICE_MS);
      else this.report(error);
    } finally {
      this.notebookSave = null;
      progress.hide();
      this.setActivity(null);
      if (!record.folder) delete records[notebook.id];
      await this.saveSettings();
    }
  }

  private saveVault(): SaveVault {
    const vault = this.app.vault;
    const fileAt = (path: string) => vault.getFileByPath(normalizePath(path));
    return {
      exists: (path) => vault.getAbstractFileByPath(normalizePath(path)) !== null,
      readText: async (path) => {
        const file = fileAt(path);
        return file ? vault.read(file) : null;
      },
      size: (path) => fileAt(path)?.stat.size ?? null,
      ensureFolder: async (path) => {
        // Level by level: the folders above may be missing too.
        let folder = "";
        for (const part of normalizePath(path).split("/")) {
          folder = folder ? folder + "/" + part : part;
          if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
        }
      },
      writeText: async (path, text) => {
        const file = fileAt(path);
        if (file) await vault.process(file, () => text);
        else await vault.create(normalizePath(path), text);
      },
      writeBinary: async (path, bytes) => {
        const file = fileAt(path);
        if (file) await vault.modifyBinary(file, bytes);
        else await vault.createBinary(normalizePath(path), bytes);
      },
    };
  }

  /** The folder of the note that is open, where the save dialog starts; without one, the folder for Studio files. */
  private openFolder(): string {
    const parent = this.openNoteFolder();
    if (!parent) return this.studioFolder();
    return parent.isRoot() ? "" : parent.path;
  }

  /**
   * Opens a vault file. When a tab already shows it, that tab comes to the front and a notice says the file
   * is already open, so the button that asked never looks as if it did nothing.
   */
  async showFile(file: TFile): Promise<void> {
    const tabs: WorkspaceLeaf[] = [];
    this.app.workspace.iterateRootLeaves((leaf) => {
      if (leaf.getViewState().state?.file === file.path) tabs.push(leaf);
    });
    const shown = tabs[0];
    if (!shown) {
      await this.app.workspace.getLeaf(false).openFile(file);
      return;
    }
    await this.app.workspace.revealLeaf(shown);
    this.app.workspace.setActiveLeaf(shown, { focus: true });
    new Notice(t("file_already_open", { title: file.basename }));
  }

  /**
   * The file in use, as long as it is still open in a tab. Obsidian goes on naming the last file after its
   * tab is closed; with nothing open there is no file to send and no folder to start from.
   */
  private openFile(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    if (!file) return null;
    // Only tabs count: the sidebar's own panes (backlinks, outline) keep naming the last file too.
    let open = false;
    this.app.workspace.iterateRootLeaves((leaf) => {
      if (leaf.getViewState().state?.file === file.path) open = true;
    });
    return open ? file : null;
  }

  private openNoteFolder(): TFolder | null {
    return this.openFile()?.parent ?? null;
  }

  studioFolder(): string {
    const remembered = rememberedFolder(this.settings.studioFolder);
    if (remembered !== null) return remembered ? normalizePath(remembered) : "";
    const parent = this.openNoteFolder();
    if (!parent) return DEFAULT_FOLDER;
    return parent.isRoot() ? "" : parent.path;
  }

  /**
   * The folder an existing Studio item is saved to: the one chosen when it was started here, else the user is
   * asked; null when they back out. The dialog shows also when a folder for Studio files is remembered: it
   * starts with that folder, its switch on.
   */
  private async itemFolder(artifactId: string, title: string): Promise<string | null> {
    const job = this.tracker.jobFor(artifactId);
    if (job && job.folder !== null) return job.folder;
    const remembered = rememberedFolder(this.settings.studioFolder);
    const choice = await chooseFolder(this.app, {
      title,
      folder: remembered ?? this.openFolder(),
      folderDesc: t("studio_save_folder_desc"),
      rememberDesc: t("studio_save_remember_desc"),
      remembered: remembered !== null,
    });
    if (!choice) return null;
    // The folder is remembered as the switch was left: switched off, a remembered one is forgotten.
    const setting = rememberedAfter(choice.folder, choice.remember);
    if (setting !== this.settings.studioFolder) {
      this.settings.studioFolder = setting;
      await this.saveSettings();
    }
    return choice.folder;
  }

  async artifacts(): Promise<Artifact[]> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => this.api.artifacts(await this.target(notebook)));
  }

  /** The selected notebook's destination. Empty is the vault root, null means off. */
  studioDownloadFolder(): string | null {
    const notebook = this.settings.notebook;
    const entry = notebook && this.tracker.downloadFor(notebook);
    return entry?.enabled ? entry.folder : null;
  }

  async configureStudioDownloads(): Promise<void> {
    const notebook = this.settings.notebook;
    if (!notebook) return;
    const current = this.tracker.downloadFor(notebook);
    const note = t("studio_auto_desc", { notebook: notebookLabel(notebook, t("notebook_untitled")) });
    const choice = await chooseFolder(this.app, {
      title: t("studio_auto"),
      note: current?.enabled ? note + " " + t("studio_auto_current", { folder: current.folder || t("studio_vault_root") }) : note,
      folder: current?.folder ?? this.studioFolder(),
      folderDesc: t("studio_auto_folder"),
      saveLabel: t("studio_auto_save"),
      stopLabel: current?.enabled ? t("studio_auto_off") : undefined,
    });
    if (!choice || this.unloaded) return;
    const folder = choice.folder ? normalizePath(choice.folder) : "";
    if (!choice.stop && folder) {
      if (this.app.vault.getFileByPath(folder)) {
        new Notice(t("notes_bad_folder"));
        return;
      }
      await this.vaultFiles().ensureFolder(folder);
    }
    const entry = current ?? { notebookId: notebook.id, authUserId: notebook.authUserId, folder, enabled: false, paths: {} };
    if (!current) this.settings.studioDownloads.push(entry);
    if (choice.stop || folder !== entry.folder) this.tracker.stopDownloads(entry);
    entry.enabled = !choice.stop;
    entry.folder = folder;
    await this.saveSettings();
    this.refreshViews();
    if (entry.enabled) await this.syncStudioDownloads(entry);
  }

  /** Catch up at startup and every 15 minutes, even when a different notebook is open. */
  async syncStudioDownloads(asked?: StudioDownload): Promise<void> {
    for (const entry of asked ? [asked] : this.settings.studioDownloads) {
      if (this.unloaded || !this.session.isSignedIn()) return;
      if (!entry.enabled) continue;
      try {
        const result = await this.tracker.downloadAll(entry);
        if (!result) continue;
        const selected = this.settings.notebook;
        if (result.saved && selected && this.tracker.downloadFor(selected) === entry) this.refreshViews("studio");
        if (asked) {
          const lines = [tCount("studio_saved_many", result.saved, { folder: entry.folder || t("studio_vault_root") })];
          if (result.failed) lines.push(tCount("notebook_save_failed", result.failed));
          new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
        }
      } catch (error) {
        if (asked) this.report(error);
        else this.noteProblem(error);
      }
    }
  }

  async saveCanvas(artifact?: Artifact): Promise<void> {
    const notebook = await this.currentNotebook();
    let map: { id: string; title: string } | null | undefined = artifact;
    if (!map) {
      const maps = await this.withAccess(async () => this.api.mindMaps(await this.target(notebook)));
      if (!maps.length) {
        new Notice(t("canvas_empty"));
        return;
      }
      map = await pickMindMap(this.app, maps);
    }
    if (!map) return;
    const selected = map;
    const folder = await this.itemFolder(selected.id, t("canvas_save"));
    if (folder === null) return;
    const path = await this.withAccess(async () => this.tracker.saveCanvas(await this.target(notebook), selected, folder));
    new Notice(t("studio_saved", { title: selected.title, path }));
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.app.workspace.getLeaf("tab").openFile(file);
  }

  /** Opens the dialog for a new Studio item, on the given kind when the sidebar's button named one. */
  openGenerate(kind?: string): void {
    this.refreshStudioConfig();
    // The dialog opens at once: it reads the list of sources itself, to say how many the item would use.
    void this.currentNotebook()
      .then(() => new GenerateModal(this.app, this, kind).open())
      .catch((error: unknown) => this.report(error));
  }

  /** Starts a Studio item and tracks it until Gemini Notebook has made it. */
  async generate(choice: GenerateChoice): Promise<void> {
    const notebook = await this.currentNotebook();
    const title = t(("studio_kind_" + choice.info.kind) as MessageKey);
    await this.withAccess(async () => {
      const target = await this.target(notebook);
      const sourceIds = await this.enabledSourceIds(false);
      if (sourceIds.length === 0) throw new McpError("tool", "all_sources_off", { code: "all_sources_off" });
      const id = await this.api.generate(target, { tool: choice.info.tool, sourceIds, language: choice.language, prompt: choice.prompt, options: requestOptions(choice.info, choice.options, choice.language) });
      await this.tracker.track(target, id, choice.info.kind, title, choice.folder);
    });
    // The next dialog starts at the language this item is made in.
    if (this.settings.outputLanguage !== choice.language) {
      this.settings.outputLanguage = choice.language;
      await this.saveSettings();
    }
    const folder = choice.folder ?? this.studioDownloadFolder();
    const message = folder === null
      ? t("studio_started_no_save", { title })
      : t("studio_started", { title, folder: folder || t("studio_vault_root") });
    new Notice(message, SUMMARY_NOTICE_MS);
    this.refreshViews("studio");
  }

  /**
   * Saves a finished Studio item into the vault now and returns the file's path; null when the user backs out
   * of choosing its folder. With `copy`, an item that is saved already is saved once more, into a folder
   * that is asked for; "Open" then leads to that newest copy, and the earlier file stays where it is.
   */
  async saveArtifact(artifact: Artifact, copy = false): Promise<string | null> {
    const notebook = await this.currentNotebook();
    // Another copy of an item that is saved already goes wherever the user says, this once.
    const savedAt = this.tracker.savedPath(notebook, artifact.id);
    const folder = copy
      ? ((
          await chooseFolder(this.app, {
            title: t("studio_save_copy"),
            // The dialog says that the item is in the vault already, and where: another copy is a choice.
            note: savedAt && this.app.vault.getFileByPath(savedAt) ? t("studio_save_copy_note", { title: artifact.title, path: savedAt }) : undefined,
            folder: this.openFolder(),
            folderDesc: t("studio_save_folder_desc"),
          })
        )?.folder ?? null)
      : await this.itemFolder(artifact.id, t("studio_save"));
    if (folder === null) return null;
    return this.saveArtifactTo(notebook, artifact, folder, true);
  }

  /** Exports one finished item into a vault folder; "announce" says so when nothing else does. */
  private async saveArtifactTo(notebook: SavedNotebook, artifact: Artifact, folder: string, announce: boolean): Promise<string> {
    this.setActivity(t("studio_saving", { title: artifact.title }));
    try {
      const path = await this.withAccess(async () => this.tracker.save(await this.target(notebook), artifact, folder));
      // An item that was made elsewhere is remembered too, so it can be opened from the list later.
      if (!this.tracker.jobFor(artifact.id)) {
        await this.tracker.remember({ artifactId: artifact.id, notebookId: notebook.id, authUserId: notebook.authUserId, kind: artifact.kind, title: artifact.title, folder, status: "saved", path, startedAt: Date.now() });
        if (announce) new Notice(t("studio_saved", { title: artifact.title, path }));
      }
      return path;
    } finally {
      this.setActivity(null);
    }
  }

  /**
   * Saves several finished Studio items into one vault folder: the user ticks them in a dialog and names the
   * folder. An item that is in the vault already can be ticked too, for another copy; its row says so.
   */
  async saveArtifacts(artifacts: readonly Artifact[], view?: { type: string; order: string }): Promise<void> {
    if (this.studioSaveBusy) {
      new Notice(t("studio_save_many_busy"));
      return;
    }
    const ready = artifacts.filter((artifact) => artifact.lifecycle === "ready" && STUDIO_SAVE_FORMATS[artifact.kind] !== undefined);
    if (ready.length === 0) {
      new Notice(t("studio_save_many_none"));
      return;
    }
    this.studioSaveBusy = true;
    const label = t("studio_save_many_title");
    let progress: Notice | null = null;
    try {
      const notebook = await this.currentNotebook();
      const name = notebookLabel(notebook, t("notebook_untitled"));
      const inVault = (artifact: Artifact): boolean => this.tracker.savedPath(notebook, artifact.id) !== undefined;
      const items = ready.map((artifact) => ({
        id: artifact.id,
        title: artifact.title || kindLabel(artifact.kind),
        detail: kindLabel(artifact.kind) + (inVault(artifact) ? " · " + t("studio_in_vault") : ""),
        type: kindKey(artifact.kind),
        date: artifact.createdAt,
      }));
      const choice = await chooseImports(this.app, name, items, this.studioFolder(), {
        title: label,
        desc: t("studio_save_many_desc", { notebook: name }),
        choose: t("studio_save_many_choose"),
        selected: (count) => t("studio_save_many_selected", { count }),
        button: t("common_save"),
        // The dialog can be narrowed to one type and sorted, like the list it was opened from.
        typeLabel: kindLabel,
        typeTip: t("studio_filter_tip"),
        view,
      });
      if (!choice) return;
      const folder = choice.folder ? normalizePath(choice.folder) : "";
      const byId = new Map(ready.map((artifact) => [artifact.id, artifact]));
      progress = new Notice(label + "…", 0);
      let saved = 0;
      let failed = 0;
      for (const id of choice.ids) {
        const artifact = byId.get(id);
        if (!artifact) continue;
        progress.setMessage(label + " · " + (saved + failed + 1) + "/" + choice.ids.length);
        // One line at the end says what was saved, instead of one for every item.
        this.savingMany.add(id);
        try {
          await this.saveArtifactTo(notebook, artifact, folder, false);
          saved++;
        } catch (error) {
          if (this.stopsEverything(error)) throw error;
          failed++;
        } finally {
          this.savingMany.delete(id);
          // The item's row offers "Open" from now on; the list itself did not change.
          this.refreshViews();
        }
      }
      const lines = [tCount("studio_saved_many", saved, { folder: folder || t("studio_vault_root") })];
      if (failed > 0) lines.push(tCount("notebook_save_failed", failed));
      new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
    } catch (error) {
      this.report(error);
    } finally {
      this.studioSaveBusy = false;
      progress?.hide();
    }
  }

  async deleteArtifact(artifact: Artifact): Promise<boolean> {
    const confirmed = await confirm(this.app, { title: t("studio_delete_title"), text: t("studio_delete_text", { title: artifact.title }), confirmLabel: t("common_delete") });
    if (!confirmed) return false;
    const notebook = await this.currentNotebook();
    await this.withAccess(async () => this.api.deleteArtifact(await this.target(notebook), artifact.id));
    new Notice(t("studio_deleted", { title: artifact.title }));
    return true;
  }

  /** Looks at the Studio items that are being made. Quiet runs (the timer) say nothing when the browser is away. */
  async checkStudio(quiet = false): Promise<void> {
    if (!this.session.isSignedIn() || this.tracker.pending().length === 0) return;
    try {
      await this.tracker.check();
    } catch (error) {
      if (quiet) this.noteProblem(error);
      else this.report(error);
    }
    this.refreshStatus();
  }

  private studioJobChanged(job: StudioJob): void {
    if (job.status === "ready") new Notice(t("studio_ready", { title: job.title }), SUMMARY_NOTICE_MS);
    if (job.status === "saved" && job.path && !this.savingMany.has(job.artifactId)) new Notice(t("studio_saved", { title: job.title, path: job.path }), SUMMARY_NOTICE_MS);
    if (job.status === "failed") {
      const reason = explainCode(job.error ?? "unknown");
      new Notice(job.folder === null ? reason : t("studio_failed", { title: job.title, reason }), SUMMARY_NOTICE_MS);
    }
    this.refreshViews("studio");
  }

  private vaultFiles(): VaultFiles {
    const vault = this.app.vault;
    return {
      exists: (path) => vault.getAbstractFileByPath(normalizePath(path)) !== null,
      ensureFolder: async (path) => {
        const folder = normalizePath(path);
        if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
      },
      writeText: async (path, text) => {
        await vault.create(normalizePath(path), text);
      },
      writeBinary: async (path, bytes) => {
        await vault.createBinary(normalizePath(path), bytes);
      },
    };
  }

  async openChat(prefill?: string): Promise<void> {
    const leaf = await this.app.workspace.ensureSideLeaf(CHAT_VIEW_TYPE, "right", { active: true, reveal: true });
    if (prefill && leaf.view instanceof ChatView) leaf.view.prefill(prefill);
  }

  /** Opens the sidebar and runs one of its chat actions; for the commands that have a button there too. */
  private async inChat(work: (view: ChatView) => Promise<void>): Promise<void> {
    const leaf = await this.app.workspace.ensureSideLeaf(CHAT_VIEW_TYPE, "right", { active: true, reveal: true });
    if (leaf.view instanceof ChatView) await work(leaf.view);
  }

  // Commands and menus

  private addCommands(): void {
    this.addCommand({ id: "open-chat", name: t("command_open_chat"), callback: () => void this.openChat() });
    this.addCommand({ id: "import-notes", name: t("notes_import"), callback: () => void this.manageNotes("import") });
    this.addCommand({ id: "sync-notes", name: t("notes_sync"), callback: () => void this.manageNotes("sync") });
    this.addCommand({ id: "restore-chat", name: t("command_restore_chat"), callback: () => void this.inChat((view) => view.restoreFromNotebook()) });
    this.addCommand({ id: "save-chat", name: t("command_save_chat"), callback: () => void this.inChat((view) => view.saveAsNote()) });
    this.addCommand({ id: "import-sources", name: t("sources_import"), callback: () => void this.importSources() });
    this.addCommand({ id: "save-notebook", name: t("command_save_notebook"), callback: () => void this.saveNotebook().catch((error: unknown) => this.report(error)) });
    const sendNote = (id: string, name: string, kind: SendKind): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || (kind === "note" ? !isNote(file) : !isSendable(file))) return false;
          if (!checking) void this.sendFiles([file], kind);
          return true;
        },
      });
    };
    const sendSelection = (id: string, name: string, kind: SendKind): void => {
      this.addCommand({
        id,
        name,
        editorCheckCallback: (checking, editor, context) => {
          if (!editor.somethingSelected()) return false;
          if (!checking) void this.sendSelection(editor.getSelection(), context.file, kind);
          return true;
        },
      });
    };
    sendNote("send-current-note", t("command_send_note"), "source");
    sendNote("send-current-note-as-note", t("command_send_note_as_note"), "note");
    sendSelection("send-selection", t("command_send_selection"), "source");
    sendSelection("send-selection-as-note", t("command_send_selection_as_note"), "note");
    this.addCommand({ id: "choose-notebook", name: t("command_choose_notebook"), callback: () => void this.chooseNotebook().catch((error: unknown) => this.report(error)) });
    this.addCommand({ id: "generate", name: t("command_generate"), callback: () => this.openGenerate() });
    this.addCommand({ id: "mind-map-canvas", name: t("canvas_save"), callback: () => void this.saveCanvas().catch((error: unknown) => this.report(error)) });
    this.addCommand({ id: "check-studio", name: t("command_check_studio"), callback: () => void this.checkStudio() });
    this.addCommand({
      id: "check-connection",
      name: t("command_check_connection"),
      callback: () =>
        void this.checkConnection().then(
          (message) => new Notice(message),
          (error: unknown) => this.report(error),
        ),
    });
    this.addCommand({
      id: "sign-in",
      name: t("command_sign_in"),
      checkCallback: (checking) => {
        if (this.session.isSignedIn()) return false;
        if (!checking) void this.signIn();
        return true;
      },
    });
    this.addCommand({
      id: "sign-out",
      name: t("command_sign_out"),
      checkCallback: (checking) => {
        if (!this.session.isSignedIn()) return false;
        if (!checking) void this.signOut();
        return true;
      },
    });
  }

  private addMenus(): void {
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (isSendable(file)) {
          menu.addItem((item) => item.setTitle(t("menu_send_note")).setIcon("send").onClick(() => void this.sendFiles([file], "source")));
          if (isNote(file)) menu.addItem((item) => item.setTitle(t("menu_send_note_as_note")).setIcon("sticky-note").onClick(() => void this.sendFiles([file], "note")));
        } else if (file instanceof TFolder) {
          menu.addItem((item) => item.setTitle(t("menu_send_folder")).setIcon("send").onClick(() => void this.sendFiles(notesIn(file), "source")));
          menu.addItem((item) => item.setTitle(t("menu_send_folder_as_notes")).setIcon("sticky-note").onClick(() => void this.sendFiles(notesIn(file), "note")));
        }
      }),
    );
    this.registerEvent(
      this.app.workspace.on("files-menu", (menu, files) => {
        const chosen = files.flatMap((file) => (isSendable(file) ? [file] : file instanceof TFolder ? notesIn(file) : []));
        const notes = chosen.filter(isNote);
        if (chosen.length >= 2) menu.addItem((item) => item.setTitle(t("menu_send_notes", { count: chosen.length })).setIcon("send").onClick(() => void this.sendFiles(chosen, "source")));
        if (notes.length >= 2) menu.addItem((item) => item.setTitle(t("menu_send_notes_as_notes", { count: notes.length })).setIcon("sticky-note").onClick(() => void this.sendFiles(notes, "note")));
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        if (!editor.somethingSelected()) return;
        menu.addItem((item) => item.setTitle(t("menu_send_selection")).setIcon("send").onClick(() => void this.sendSelection(editor.getSelection(), info.file, "source")));
        menu.addItem((item) => item.setTitle(t("menu_send_selection_as_note")).setIcon("sticky-note").onClick(() => void this.sendSelection(editor.getSelection(), info.file, "note")));
        menu.addItem((item) =>
          item
            .setTitle(t("menu_ask_selection"))
            .setIcon("message-circle")
            .onClick(() => void this.openChat(t("chat_about_selection") + "\n\n" + editor.getSelection().trim())),
        );
      }),
    );
  }
}
