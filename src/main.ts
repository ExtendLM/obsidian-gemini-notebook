// ExtendLM for Gemini Notebook: sends notes and files to a notebook, asks it questions, and makes and saves
// its Studio items, through the ExtendLM MCP server and the ExtendLM extension in the user's browser. This
// file holds the plugin's state and actions; the windows are in ui/, the server calls in mcp/.

import { getLanguage, normalizePath, Notice, Plugin, TFile, TFolder, Vault, type TAbstractFile } from "obsidian";

import { CHAT_VIEW_TYPE, CLIENT_NAME, MCP_SERVER_URL, SCOPES } from "./config";
import { setLocale, t, tCount, type MessageKey } from "./i18n";
import { LinkedNotes } from "./linkedNotes";
import { describeError, explainCode, explainError, isConnectionProblem } from "./messages";
import { ExtendLMApi, NOTE_MAX_CHARS, UPLOAD_EXTENSIONS, usableSourceIds, type Account, type Answer, type Artifact, type Notebook, type NotebookSource, type NotebookTarget } from "./mcp/api";
import { McpClient } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { isAllowedServerUrl } from "./mcp/http";
import { randomToken } from "./mcp/pkce";
import { Session } from "./mcp/session";
import { isExportedByExtendLM, noteToSourceText } from "./noteText";
import { obsidianHttp } from "./obsidian/http";
import { chatMarkdown, folderSetting, rememberedFolder, toSavedTurn } from "./chatTurns";
import { noteFiles } from "./obsidian/noteFiles";
import { SecretSessionStore } from "./obsidian/secretStore";
import { DEFAULT_SETTINGS, MAX_SAVED_TURNS, notebookLabel, readSettings, type PluginSettings, type SavedChat, type SavedNotebook, type SavedTurn } from "./settings";
import { StudioTracker, type StudioJob, type VaultFiles } from "./studio";
import type { StudioKindInfo } from "./studioKinds";
import { citationId, linkedPath, NoteSync, type NoteItem, type SendKind, type SendReport } from "./sync";
import { ChatView, type RefreshScope } from "./ui/chatView";
import { confirm } from "./ui/confirmModal";
import { GenerateModal } from "./ui/generateModal";
import { chooseImports, chooseSync } from "./ui/notesModal";
import { chooseChatFolder } from "./ui/saveChatModal";
import { NEW_NOTEBOOK, pickAccount, pickMindMap, pickNotebook } from "./ui/pickers";
import { SettingsTab } from "./ui/settingsTab";
import { SignInModal } from "./ui/signInModal";
import { promptText } from "./ui/textPrompt";

const ACCOUNTS_CACHE_MS = 60_000;
const SOURCES_CACHE_MS = 120_000;
const SUMMARY_NOTICE_MS = 10_000;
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
  folder: string;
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

export default class ExtendLMPlugin extends Plugin {
  override settings: PluginSettings = readSettings(DEFAULT_SETTINGS);
  session!: Session;
  api!: ExtendLMApi;
  tracker!: StudioTracker;
  status: PluginStatus = { connection: "unknown", activity: null };
  private sync!: NoteSync;
  private linkedNotes!: LinkedNotes;
  private notesBusy = false;
  private serverUrl = MCP_SERVER_URL;
  private accountsCache: { at: number; accounts: Account[] } | null = null;
  private sourcesCache: { notebookId: string; at: number; sources: NotebookSource[] } | null = null;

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
    );
    this.status.connection = this.session.isSignedIn() ? "unknown" : "signed_out";

    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("message-circle", t("command_open_chat"), () => void this.openChat());
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addCommands();
    this.addMenus();

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (this.sync.renamed(oldPath, file.path)) void this.saveSettings();
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (this.sync.deleted(file.path)) void this.saveSettings();
      }),
    );
    // Studio items that were started keep being looked at, also after a restart.
    this.registerInterval(window.setInterval(() => void this.checkStudio(true), STUDIO_POLL_MS));
    this.app.workspace.onLayoutReady(() => void this.checkStudio(true));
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
    this.accountsCache = null;
    this.sourcesCache = null;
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
          }
          resolve(session !== null);
        },
      ).open();
    });
  }

  async signOut(): Promise<void> {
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
      return account ? !(await this.api.notebooks(account)).some((candidate) => candidate.id === notebook.id) : false;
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

  /** The Google account to work in: the only one, or the one the user picks. */
  private async chooseAccount(): Promise<Account | null> {
    const accounts = await this.withAccess(() => this.accounts(true));
    if (accounts.length === 0) throw new McpError("tool", "extension_disconnected", { code: "extension_disconnected" });
    return accounts.length === 1 ? accounts[0] : pickAccount(this.app, accounts);
  }

  /** Asks for a name and makes the notebook; null when the user gave none. */
  private async createNotebook(account: Account): Promise<Notebook | null> {
    const title = await promptText(this.app, { title: t("new_notebook_title"), placeholder: t("new_notebook_placeholder"), confirmLabel: t("new_notebook_create") });
    if (!title) return null;
    const creating = new Notice(t("new_notebook_creating"), 0);
    try {
      return await this.withAccess(() => this.api.createNotebook(account, title));
    } finally {
      creating.hide();
    }
  }

  private async useNotebook(chosen: Notebook, account: Account): Promise<SavedNotebook> {
    const notebook: SavedNotebook = { id: chosen.id, title: chosen.title, emoji: chosen.emoji, authUserId: account.authUserId };
    this.settings.notebook = notebook;
    this.sourcesCache = null;
    await this.saveSettings();
    this.refreshViews();
    new Notice(t("notebook_chosen", { notebook: notebookLabel(notebook, t("notebook_untitled")) }));
    return notebook;
  }

  /** Makes a new notebook and switches to it; the sidebar's "+" button. */
  async newNotebook(): Promise<SavedNotebook | null> {
    const account = await this.chooseAccount();
    if (!account) return null;
    const created = await this.createNotebook(account);
    return created ? this.useNotebook(created, account) : null;
  }

  /** Lets the user pick the Google account (when there are several) and a notebook, or make a new one. */
  async chooseNotebook(): Promise<SavedNotebook | null> {
    const account = await this.chooseAccount();
    if (!account) return null;
    const loading = new Notice(t("pick_notebook_loading"), 0);
    let notebooks;
    try {
      notebooks = await this.withAccess(() => this.api.notebooks(account));
    } finally {
      loading.hide();
    }
    let chosen = await pickNotebook(this.app, notebooks);
    if (chosen === NEW_NOTEBOOK) chosen = await this.createNotebook(account);
    return chosen ? this.useNotebook(chosen, account) : null;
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

  /** Sends the open file to the notebook as a source; the sidebar's "Send note" button. */
  sendActiveFile(): void {
    const file = this.app.workspace.getActiveFile();
    if (file && isSendable(file)) void this.sendFiles([file], "source");
    else new Notice(t("chat_no_note"));
  }

  async sendFiles(files: TFile[], kind: SendKind = "source"): Promise<void> {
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
      const report = await this.sendWithProgress(notebook, items, kind);
      this.showSendResult(report, name, items, skipped, kind);
    } catch (error) {
      this.report(error);
    }
  }

  /** Combine the batch question and the replacement warning. A retry after sign-in can reuse the
   * answer only for the same sources. Chat normally sends its attachments without a batch question. */
  private sendConfirmation(notebook: SavedNotebook, count: number, kind: SendKind | "chat") {
    const name = notebookLabel(notebook, t("notebook_untitled"));
    let approved: ReadonlyMap<string, string> | undefined;
    return async (replacements: ReadonlyMap<string, string>): Promise<boolean> => {
      if (approved && [...replacements.keys()].every((id) => approved?.has(id))) return true;
      if (kind === "chat" && !replacements.size) return true;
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

  private async sendWithProgress(notebook: SavedNotebook, items: NoteItem[], kind: SendKind): Promise<SendReport> {
    const abort = new AbortController();
    const confirmSend = this.sendConfirmation(notebook, items.length, kind);
    const progress: { notice?: Notice; label?: HTMLElement } = {};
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
          },
        });
        // Signing in or approving is asked for once by withAccess, which then runs this again; what went
        // through already counts as unchanged.
        const stopped = report.stoppedBy;
        if (stopped && (stopped.kind === "sign_in_required" || stopped.kind === "more_access_required")) throw stopped;
        return report;
      });
    } finally {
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
      const title = t("send_selection_title", { title: file?.basename ?? t("plugin_name") });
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
  async notebookChat(): Promise<{ notebookId: string; conversationId: string | undefined; turns: SavedTurn[] }> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => {
      const chat = await this.api.lastChat(await this.target(notebook), MAX_SAVED_TURNS);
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
   * Writes a conversation into a new note, opens it in a new tab and returns its path. The folder is the one
   * remembered for saved chats, else the user is asked; null when they back out.
   */
  async saveChat(turns: readonly SavedTurn[]): Promise<string | null> {
    const notebook = await this.currentNotebook();
    let folder = rememberedFolder(this.settings.chatFolder);
    if (folder === null) {
      const choice = await chooseChatFolder(this.app, this.openFolder());
      if (!choice) return null;
      folder = choice.folder;
      if (choice.remember) {
        this.settings.chatFolder = folderSetting(folder, false);
        await this.saveSettings();
      }
    }
    const now = new Date();
    const two = (value: number): string => String(value).padStart(2, "0");
    const date = now.getFullYear() + "-" + two(now.getMonth() + 1) + "-" + two(now.getDate());
    const title = notebook.title || t("notebook_untitled");
    const { sent, sentNotes } = this.settings;
    // A citation whose source came from this vault links back to its file.
    const linkFor = (citation: SavedTurn["citations"][number]): string | null => {
      const links = new Set<string>();
      for (const id of citation.sourceIds ?? []) {
        const path = linkedPath(sent, notebook.id, id) ?? linkedPath(sentNotes, notebook.id, id);
        const file = path ? this.app.vault.getFileByPath(path) : null;
        if (file) links.add(this.app.fileManager.generateMarkdownLink(file, folder ? folder + "/chat.md" : "chat.md").replace(/^!/, ""));
      }
      return links.size > 0 ? [...links].join(", ") : null;
    };
    const content = chatMarkdown(t("chat_note_intro", { notebook: title, date }), turns, linkFor);
    const created = await noteFiles(this.app.vault).create(folder, t("chat_note_name", { notebook: title, date }), content);
    const file = this.app.vault.getFileByPath(created.path);
    if (file) await this.app.workspace.getLeaf("tab").openFile(file);
    return created.path;
  }

  // Studio

  /** The language Studio items are made in: the setting, or Obsidian's own language. */
  outputLanguage(): string {
    const chosen = this.settings.outputLanguage.trim();
    return LANGUAGE_CODE.test(chosen) ? chosen : getLanguage();
  }

  isLanguageCode(code: string): boolean {
    return LANGUAGE_CODE.test(code);
  }

  /** Where Studio files go unless told otherwise: the setting, or the folder of the open note. */
  /** The folder of the note that is open, where the save dialog starts; without one, the folder for Studio files. */
  private openFolder(): string {
    const parent = this.app.workspace.getActiveFile()?.parent;
    if (!parent) return this.studioFolder();
    return parent.isRoot() ? "" : parent.path;
  }

  studioFolder(): string {
    const chosen = this.settings.studioFolder.trim();
    if (chosen) return normalizePath(chosen);
    const parent = this.app.workspace.getActiveFile()?.parent;
    return parent && !parent.isRoot() ? parent.path : "";
  }

  async artifacts(): Promise<Artifact[]> {
    const notebook = await this.currentNotebook();
    return this.withAccess(async () => this.api.artifacts(await this.target(notebook)));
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
    const folder = this.tracker.jobFor(selected.id)?.folder ?? this.studioFolder();
    const path = await this.withAccess(async () => this.tracker.saveCanvas(await this.target(notebook), selected, folder));
    new Notice(t("studio_saved", { title: selected.title, path }));
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.app.workspace.getLeaf("tab").openFile(file);
  }

  /** Opens the dialog for a new Studio item, on the given kind when the sidebar's button named one. */
  openGenerate(kind?: string): void {
    void this.currentNotebook()
      .then(async () => new GenerateModal(this.app, this, (await this.enabledSourceIds(true)).length, kind).open())
      .catch((error: unknown) => this.report(error));
  }

  /** Starts a Studio item; it is saved into the folder when Gemini Notebook has made it. */
  async generate(choice: GenerateChoice): Promise<void> {
    const notebook = await this.currentNotebook();
    const title = t(("studio_kind_" + choice.info.kind) as MessageKey);
    await this.withAccess(async () => {
      const target = await this.target(notebook);
      const sourceIds = await this.enabledSourceIds(false);
      if (sourceIds.length === 0) throw new McpError("tool", "all_sources_off", { code: "all_sources_off" });
      const id = await this.api.generate(target, { tool: choice.info.tool, sourceIds, language: choice.language, prompt: choice.prompt, options: choice.options });
      await this.tracker.track(target, id, choice.info.kind, title, choice.folder);
    });
    new Notice(t("studio_started", { title, folder: choice.folder || t("studio_vault_root") }), SUMMARY_NOTICE_MS);
    this.refreshViews("studio");
  }

  /** Saves a finished Studio item into the vault now and returns the file's path. */
  async saveArtifact(artifact: Artifact): Promise<string> {
    const notebook = await this.currentNotebook();
    this.setActivity(t("studio_saving", { title: artifact.title }));
    try {
      const path = await this.withAccess(async () => this.tracker.save(await this.target(notebook), artifact, this.tracker.jobFor(artifact.id)?.folder ?? this.studioFolder()));
      // An item that was made elsewhere is remembered too, so it can be opened from the list later.
      if (!this.tracker.jobFor(artifact.id)) {
        this.settings.jobs.push({ artifactId: artifact.id, notebookId: notebook.id, authUserId: notebook.authUserId, kind: artifact.kind, title: artifact.title, folder: "", status: "saved", path, startedAt: Date.now() });
        await this.saveSettings();
        new Notice(t("studio_saved", { title: artifact.title, path }));
      }
      return path;
    } finally {
      this.setActivity(null);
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
    if (job.status === "saved" && job.path) new Notice(t("studio_saved", { title: job.title, path: job.path }), SUMMARY_NOTICE_MS);
    if (job.status === "failed") new Notice(t("studio_failed", { title: job.title, reason: explainCode(job.error ?? "unknown") }), SUMMARY_NOTICE_MS);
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
