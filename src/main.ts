// ExtendLM for Gemini Notebook: sends notes to a notebook and asks it questions, through the ExtendLM MCP
// server and the ExtendLM extension in the user's browser. This file wires commands, menus and the sidebar
// to the pieces in mcp/, sync.ts and ui/.

import { getLanguage, Notice, Plugin, TFile, TFolder, Vault, type TAbstractFile } from "obsidian";

import { CHAT_VIEW_TYPE, CLIENT_NAME, MCP_SERVER_URL, SCOPES } from "./config";
import { setLocale, t, tCount } from "./i18n";
import { describeError } from "./messages";
import { ExtendLMApi, NOTE_MAX_CHARS, type Account, type Answer, type NotebookTarget } from "./mcp/api";
import { McpClient } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { isAllowedServerUrl } from "./mcp/http";
import { randomToken } from "./mcp/pkce";
import { Session } from "./mcp/session";
import { isExportedByExtendLM, noteToSourceText } from "./noteText";
import { obsidianHttp } from "./obsidian/http";
import { SecretSessionStore } from "./obsidian/secretStore";
import { DEFAULT_SETTINGS, notebookLabel, type PluginSettings, type SavedNotebook } from "./settings";
import { NoteSync, type NoteItem, type SendKind, type SendReport } from "./sync";
import { ChatView } from "./ui/chatView";
import { confirm } from "./ui/confirmModal";
import { pickAccount, pickNotebook } from "./ui/pickers";
import { SettingsTab } from "./ui/settingsTab";
import { SignInModal } from "./ui/signInModal";

const ACCOUNTS_CACHE_MS = 60_000;
const TITLES_CACHE_MS = 120_000;
const SUMMARY_NOTICE_MS = 10_000;

export interface AskOptions {
  signal: AbortSignal;
  /** A note to add to the notebook (or refresh there) before asking. */
  includeFile: TFile | null;
  onStatus: (status: string) => void;
}

export interface AskResult {
  notebookId: string;
  answer: Answer;
  titles: ReadonlyMap<string, string>;
}

const isNote = (file: TAbstractFile): file is TFile => file instanceof TFile && file.extension === "md";

const notesIn = (folder: TFolder): TFile[] => {
  const notes: TFile[] = [];
  Vault.recurseChildren(folder, (child) => {
    if (isNote(child)) notes.push(child);
  });
  return notes;
};

export default class ExtendLMPlugin extends Plugin {
  override settings: PluginSettings = { ...DEFAULT_SETTINGS, sent: {}, sentNotes: {}, recent: {} };
  session!: Session;
  api!: ExtendLMApi;
  private sync!: NoteSync;
  private serverUrl = MCP_SERVER_URL;
  private accountsCache: { at: number; accounts: Account[] } | null = null;
  private titlesCache: { notebookId: string; at: number; titles: Map<string, string> } | null = null;

  override async onload(): Promise<void> {
    setLocale(getLanguage());
    const saved = (await this.loadData()) as Partial<PluginSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...saved, sent: saved?.sent ?? {}, sentNotes: saved?.sentNotes ?? {}, recent: saved?.recent ?? {} };
    if (isAllowedServerUrl(this.settings.serverUrl)) this.serverUrl = this.settings.serverUrl;

    this.session = new Session(obsidianHttp, new SecretSessionStore(this.app), this.serverUrl);
    this.api = new ExtendLMApi(new McpClient(obsidianHttp, this.serverUrl, this.session), obsidianHttp, () => randomToken(18));
    this.sync = new NoteSync(this.api, this.settings.sent, this.settings.sentNotes, this.settings.recent, () => this.saveSettings());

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
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Shows what went wrong. A cancelled action needs no message. */
  report(error: unknown): void {
    if (isMcpError(error) && error.kind === "cancelled") return;
    new Notice(describeError(error), SUMMARY_NOTICE_MS);
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.refresh();
    }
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
            new Notice(t("sign_in_done"));
            this.refreshViews();
          }
          resolve(session !== null);
        },
      ).open();
    });
  }

  async signOut(): Promise<void> {
    await this.session.signOut();
    this.accountsCache = null;
    new Notice(t("sign_out_done"));
    this.refreshViews();
  }

  /**
   * Runs work that needs the server. When the user is not signed in, or the server wants approval for more
   * access, it asks once and runs the work again.
   */
  private async withAccess<T>(work: () => Promise<T>): Promise<T> {
    if (!this.session.isSignedIn() && !(await this.signIn())) throw new McpError("cancelled", "Not signed in");
    try {
      return await work();
    } catch (error) {
      if (!isMcpError(error)) throw error;
      if (error.kind === "tool") this.accountsCache = null;
      if (error.kind === "sign_in_required") {
        this.refreshViews();
        if (await this.signIn()) return work();
        throw new McpError("cancelled", "Not signed in");
      }
      if (error.kind === "more_access_required") {
        // The same registration, approved again with the scopes the server listed.
        if (await this.signIn(error.detail.scope ?? SCOPES, this.session.clientId())) return work();
        throw new McpError("cancelled", "Access was not approved");
      }
      throw error;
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
  private async target(notebook: SavedNotebook): Promise<NotebookTarget> {
    const accounts = await this.accounts();
    const account = accounts.find((candidate) => candidate.authUserId === notebook.authUserId);
    if (!account) {
      this.accountsCache = null;
      const code = accounts.length === 0 ? "extension_disconnected" : "notebook_user_not_found";
      throw new McpError("tool", code, { code });
    }
    return { extensionConnection: account.extensionConnection, authUserId: account.authUserId, notebookId: notebook.id };
  }

  async checkConnection(): Promise<string> {
    const accounts = await this.withAccess(() => this.accounts(true));
    if (accounts.length === 0) throw new McpError("tool", "extension_disconnected", { code: "extension_disconnected" });
    return tCount("settings_connection_ok", accounts.length);
  }

  /** Lets the user pick the Google account (when there are several) and the notebook; null when they back out. */
  async chooseNotebook(): Promise<SavedNotebook | null> {
    const accounts = await this.withAccess(() => this.accounts(true));
    if (accounts.length === 0) throw new McpError("tool", "extension_disconnected", { code: "extension_disconnected" });
    const account = accounts.length === 1 ? accounts[0] : await pickAccount(this.app, accounts);
    if (!account) return null;
    const loading = new Notice(t("pick_notebook_loading"), 0);
    let notebooks;
    try {
      notebooks = await this.withAccess(() => this.api.notebooks(account));
    } finally {
      loading.hide();
    }
    if (notebooks.length === 0) {
      new Notice(t("pick_notebook_none"));
      return null;
    }
    const chosen = await pickNotebook(this.app, notebooks);
    if (!chosen) return null;
    const notebook: SavedNotebook = { id: chosen.id, title: chosen.title, emoji: chosen.emoji, authUserId: account.authUserId };
    this.settings.notebook = notebook;
    this.titlesCache = null;
    await this.saveSettings();
    this.refreshViews();
    new Notice(t("notebook_chosen", { notebook: notebookLabel(notebook, t("notebook_untitled")) }));
    return notebook;
  }

  private async sourceTitles(target: NotebookTarget): Promise<ReadonlyMap<string, string>> {
    const cached = this.titlesCache;
    if (cached && cached.notebookId === target.notebookId && Date.now() - cached.at < TITLES_CACHE_MS) return cached.titles;
    const titles = await this.api.sourceTitles(target);
    this.titlesCache = { notebookId: target.notebookId, at: Date.now(), titles };
    return titles;
  }

  // Sending notes

  /** Sends vault notes to the chosen notebook, as sources or as notes in its notes list. */
  async sendFiles(files: TFile[], kind: SendKind = "source"): Promise<void> {
    const notes = files.filter(isNote);
    const wanted = this.settings.skipExported ? notes.filter((file) => !isExportedByExtendLM(this.app.metadataCache.getFileCache(file)?.frontmatter)) : notes;
    const skipped = notes.length - wanted.length;
    if (wanted.length === 0) {
      new Notice(t(notes.length > 0 ? "send_only_exported" : "send_no_notes"));
      return;
    }
    try {
      const notebook = this.settings.notebook ?? (await this.chooseNotebook());
      if (!notebook) return;
      const name = notebookLabel(notebook, t("notebook_untitled"));
      if (wanted.length > 1) {
        const confirmed = await confirm(this.app, {
          title: t("send_confirm_title"),
          text: t(kind === "note" ? "send_confirm_text_notes" : "send_confirm_text", { count: wanted.length, notebook: name }),
          detail: t("send_confirm_actions"),
          confirmLabel: t("send_confirm_button"),
        });
        if (!confirmed) return;
      }
      const items = wanted.map((file): NoteItem => ({ path: file.path, title: file.basename, mtime: file.stat.mtime, read: () => this.app.vault.cachedRead(file) }));
      const report = await this.sendWithProgress(notebook, items, kind);
      this.showSendResult(report, name, items, skipped, kind);
    } catch (error) {
      this.report(error);
    }
  }

  private async sendWithProgress(notebook: SavedNotebook, items: NoteItem[], kind: SendKind): Promise<SendReport> {
    const abort = new AbortController();
    let progressText: HTMLElement | null = null;
    let progress: Notice | null = null;
    if (items.length > 1) {
      const fragment = createFragment();
      progressText = fragment.createSpan();
      fragment.createEl("button", { text: t("common_cancel"), cls: "extendlm-notice-cancel" }).addEventListener("click", () => abort.abort());
      progress = new Notice(fragment, 0);
    }
    try {
      return await this.withAccess(async () => {
        const report = await this.sync.send(await this.target(notebook), items, {
          kind,
          signal: abort.signal,
          onProgress: (index, total, title) => progressText?.setText(t("send_progress", { index, total, title })),
        });
        // Signing in or approving is asked for once by withAccess, which then runs this again; notes that
        // went through already count as unchanged.
        const stopped = report.stoppedBy;
        if (stopped && (stopped.kind === "sign_in_required" || stopped.kind === "more_access_required")) throw stopped;
        return report;
      });
    } finally {
      progress?.hide();
      this.titlesCache = null;
    }
  }

  private showSendResult(report: SendReport, notebook: string, items: NoteItem[], skipped: number, kind: SendKind): void {
    const asNote = kind === "note";
    const first = items[0];
    if (items.length === 1 && first && skipped === 0) {
      const problem = report.stoppedBy ?? report.failed[0]?.error;
      if (problem) {
        this.report(problem);
        return;
      }
      const key = report.added
        ? asNote ? "note_one_added" : "send_one_added"
        : report.updated
          ? asNote ? "note_one_updated" : "send_one_updated"
          : asNote ? "note_one_unchanged" : "send_one_unchanged";
      new Notice(t(key, { title: first.title, notebook }));
      return;
    }
    const lines = [t(asNote ? "note_summary" : "send_summary", { notebook, added: report.added, updated: report.updated, unchanged: report.unchanged })];
    const failure = report.failed[0];
    if (failure) lines.push(t("send_summary_failed", { count: report.failed.length, reason: describeError(failure.error) }));
    if (skipped > 0) lines.push(t("send_summary_skipped", { count: skipped }));
    if (report.stoppedBy) lines.push(t("send_stopped", { reason: describeError(report.stoppedBy) }));
    new Notice(lines.join("\n"), SUMMARY_NOTICE_MS);
  }

  /** Sends selected text as its own source or note. It is not remembered, so sending it again adds it again. */
  async sendSelection(selection: string, file: TFile | null, kind: SendKind = "source"): Promise<void> {
    if (!selection.trim()) {
      new Notice(t("send_no_selection"));
      return;
    }
    try {
      const notebook = this.settings.notebook ?? (await this.chooseNotebook());
      if (!notebook) return;
      const title = t("send_selection_title", { title: file?.basename ?? t("plugin_name") });
      const text = noteToSourceText(file?.path ?? title, selection);
      if (kind === "note") {
        if (text.length > NOTE_MAX_CHARS) throw new McpError("tool", "note_too_long", { code: "note_too_long" });
        await this.withAccess(async () => this.api.createNote(await this.target(notebook), title, text));
      } else {
        await this.withAccess(async () => this.sync.addSource(await this.target(notebook), title, text));
        await this.saveSettings();
        this.titlesCache = null;
      }
      new Notice(t(kind === "note" ? "note_one_added" : "send_one_added", { title, notebook: notebookLabel(notebook, t("notebook_untitled")) }));
    } catch (error) {
      this.report(error);
    }
  }

  // Asking

  async askNotebook(question: string, conversationFor: (notebookId: string) => string | undefined, options: AskOptions): Promise<AskResult> {
    const notebook = this.settings.notebook ?? (await this.chooseNotebook());
    if (!notebook) throw new McpError("cancelled", "No notebook chosen");
    return this.withAccess(async () => {
      const target = await this.target(notebook);
      const file = options.includeFile;
      if (file) {
        options.onStatus(t("chat_updating_note", { title: file.basename }));
        const item: NoteItem = { path: file.path, title: file.basename, mtime: file.stat.mtime, read: () => this.app.vault.cachedRead(file) };
        const report = await this.sync.send(target, [item], { signal: options.signal });
        const problem = report.stoppedBy ?? report.failed[0]?.error;
        if (problem) throw problem instanceof Error ? problem : new Error(describeError(problem));
        if (report.added || report.updated) this.titlesCache = null;
      }
      options.onStatus(t("chat_thinking"));
      const answer = await this.api.ask(target, question, conversationFor(notebook.id), { signal: options.signal });
      const titles = answer.citations.length > 0 ? await this.sourceTitles(target) : new Map<string, string>();
      return { notebookId: notebook.id, answer, titles };
    });
  }

  async openChat(prefill?: string): Promise<void> {
    const leaf = await this.app.workspace.ensureSideLeaf(CHAT_VIEW_TYPE, "right", { active: true, reveal: true });
    if (prefill && leaf.view instanceof ChatView) leaf.view.prefill(prefill);
  }

  // Commands and menus

  private addCommands(): void {
    this.addCommand({ id: "open-chat", name: t("command_open_chat"), callback: () => void this.openChat() });
    const sendNote = (id: string, name: string, kind: SendKind): void => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || !isNote(file)) return false;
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
        if (isNote(file)) {
          menu.addItem((item) => item.setTitle(t("menu_send_note")).setIcon("send").onClick(() => void this.sendFiles([file], "source")));
          menu.addItem((item) => item.setTitle(t("menu_send_note_as_note")).setIcon("sticky-note").onClick(() => void this.sendFiles([file], "note")));
        } else if (file instanceof TFolder) {
          menu.addItem((item) => item.setTitle(t("menu_send_folder")).setIcon("send").onClick(() => void this.sendFiles(notesIn(file), "source")));
          menu.addItem((item) => item.setTitle(t("menu_send_folder_as_notes")).setIcon("sticky-note").onClick(() => void this.sendFiles(notesIn(file), "note")));
        }
      }),
    );
    this.registerEvent(
      this.app.workspace.on("files-menu", (menu, files) => {
        const notes = files.flatMap((file) => (isNote(file) ? [file] : file instanceof TFolder ? notesIn(file) : []));
        if (notes.length < 2) return;
        menu.addItem((item) => item.setTitle(t("menu_send_notes", { count: notes.length })).setIcon("send").onClick(() => void this.sendFiles(notes, "source")));
        menu.addItem((item) => item.setTitle(t("menu_send_notes_as_notes", { count: notes.length })).setIcon("sticky-note").onClick(() => void this.sendFiles(notes, "note")));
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
