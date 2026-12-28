// The sidebar: the notebook in use, the status of the way to the browser, and three tabs that each take the
// rest of its height: the notebook's sources, a chat with it that can bring the open note and other files
// along, and its Studio items.

import { ItemView, MarkdownRenderer, MarkdownView, Notice, setIcon, TFile, type WorkspaceLeaf } from "obsidian";

import { CHAT_VIEW_TYPE } from "../config";
import { t, tCount } from "../i18n";
import type ExtendLMPlugin from "../main";
import { isSendable } from "../main";
import { sameChat, toSavedTurn } from "../chatTurns";
import { isMcpError } from "../mcp/errors";
import { describeError, errorHelp } from "../messages";
import { notebookLabel, type SavedTurn } from "../settings";
import { citationId, linkedPath } from "../sync";
import { linkCitationMarkers, openCitation } from "./citations";
import { confirm } from "./confirmModal";
import { pickVaultFile } from "./fileSuggest";
import { renderSourcesLink } from "./sourcesLink";
import { SourcesPanel } from "./sourcesPanel";
import { renderStatus } from "./statusPanel";
import { StudioPanel } from "./studioPanel";

const QUESTION_MAX_CHARS = 10_000;
/** A note with one question and answer is named after the question, cut to this length. */
const TURN_NOTE_NAME_CHARS = 80;
const STATUS_CHECK_MS = 60_000;

/** What a plugin change touched, so only that part of the sidebar reads the server again. */
export type RefreshScope = "sources" | "studio";

/** In Gemini Notebook's own order. */
type SidebarTab = "sources" | "chat" | "studio";

interface Turn {
  question: string;
  questionEl: HTMLElement;
  bodyEl: HTMLElement;
  statusEl: HTMLElement | null;
}

export class ChatView extends ItemView {
  private turnCount = 0;
  /** The conversation continues only within the notebook it started in. */
  private conversation: { notebookId: string; id: string | undefined } | null = null;
  private abort: AbortController | null = null;
  /** The conversation on screen, for saving it as a note and for comparing it with Gemini Notebook's. */
  private turns: SavedTurn[] = [];
  /** A conversation is being loaded from Gemini Notebook. */
  private loadingChat = false;
  private shownNotebookId: string | undefined;
  /** Files picked with @, sent along with every question until removed. */
  private contextFiles: TFile[] = [];

  private notebookButton: HTMLButtonElement | null = null;
  private notebookCaptionEl: HTMLElement | null = null;
  private notebookLabelEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private footerEl: HTMLElement | null = null;
  private saveNotebookEl: HTMLElement | null = null;
  private sourcesPanel: SourcesPanel | null = null;
  private studioPanel: StudioPanel | null = null;
  private tab: SidebarTab = "chat";
  /** Where the conversation was scrolled to when another tab was opened; a hidden list forgets it. */
  private feedScroll: number | null = null;
  private tabsEl: HTMLElement | null = null;
  private chatPaneEl: HTMLElement | null = null;
  private feedEl: HTMLElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private askButton: HTMLButtonElement | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("chat_title");
  }

  override getIcon(): string {
    return "message-circle";
  }

  override async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("extendlm-chat");

    const header = root.createDiv({ cls: "extendlm-chat-header" });
    // The notebook in use reads as a selector; the "+" next to it makes a new notebook.
    this.notebookButton = header.createEl("button", { cls: "extendlm-notebook-button", attr: { "aria-label": t("command_choose_notebook") } });
    this.notebookCaptionEl = this.notebookButton.createSpan({ cls: "extendlm-notebook-caption", text: t("settings_notebook_name") });
    this.notebookLabelEl = this.notebookButton.createSpan({ cls: "extendlm-notebook-label" });
    setIcon(this.notebookButton.createSpan({ cls: "extendlm-notebook-chevron" }), "chevrons-up-down");
    this.registerDomEvent(this.notebookButton, "click", () => void this.plugin.chooseNotebook().catch((error: unknown) => this.plugin.report(error)));
    const newNotebook = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("pick_notebook_new") } });
    setIcon(newNotebook, "plus");
    this.registerDomEvent(newNotebook, "click", () => void this.plugin.newNotebook().catch((error: unknown) => this.plugin.report(error)));
    const saveNotebook = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("command_save_notebook") } });
    this.saveNotebookEl = saveNotebook;
    setIcon(saveNotebook, "folder-down");
    this.registerDomEvent(saveNotebook, "click", () => void this.plugin.saveNotebook().catch((error: unknown) => this.plugin.report(error)));

    this.statusEl = root.createDiv({ cls: "extendlm-status" });
    this.tabsEl = root.createDiv({ cls: "extendlm-tabs", attr: { role: "tablist" } });
    this.sourcesPanel = new SourcesPanel(root.createDiv({ cls: "extendlm-pane" }), this.plugin, () => {
      this.renderTabs();
      // The list was read: the links can say how many of how many.
      this.renderSourceLinks();
    });
    const chatPane = root.createDiv({ cls: "extendlm-pane" });
    this.chatPaneEl = chatPane;
    this.studioPanel = new StudioPanel(root.createDiv({ cls: "extendlm-pane" }), this.plugin, () => this.renderTabs());
    this.feedEl = chatPane.createDiv({ cls: "extendlm-feed" });

    const footer = chatPane.createDiv({ cls: "extendlm-footer" });
    this.footerEl = footer;
    this.chipsEl = footer.createDiv({ cls: "extendlm-chips" });
    const inputRow = footer.createDiv({ cls: "extendlm-input-row" });
    this.inputEl = inputRow.createEl("textarea", { cls: "extendlm-input", attr: { placeholder: t("chat_placeholder"), rows: "2", maxlength: String(QUESTION_MAX_CHARS) } });
    this.registerDomEvent(this.inputEl, "keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "@" && this.startsWord()) {
        event.preventDefault();
        void this.addContextFile();
        return;
      }
      if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      void this.ask();
    });
    this.askButton = inputRow.createEl("button", { cls: "mod-cta extendlm-ask" });
    this.registerDomEvent(this.askButton, "click", () => {
      if (this.abort) this.abort.abort();
      else void this.ask();
    });

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.renderChips()));
    // The status line follows the browser: asking the server about it is free of charge.
    this.registerInterval(
      window.setInterval(() => {
        if (this.contentEl.isShown() && this.plugin.session.isSignedIn()) void this.plugin.checkStatus();
      }, STATUS_CHECK_MS),
    );
    this.refresh();
    void this.plugin.checkStatus();
  }

  override async onClose(): Promise<void> {
    this.abort?.abort();
  }

  /** Brings the sidebar up to date; called when the plugin's state changes. */
  refresh(scope?: RefreshScope): void {
    const signedIn = this.plugin.session.isSignedIn();
    this.contentEl.toggleClass("is-signed-out", !signedIn);
    const notebook = signedIn ? this.plugin.settings.notebook : undefined;
    if (notebook?.id !== this.shownNotebookId) {
      this.shownNotebookId = notebook?.id;
      this.restoreChat();
    }
    this.notebookLabelEl?.setText(notebook ? notebookLabel(notebook, t("notebook_untitled")) : t("chat_choose_notebook"));
    // Without a notebook the button already says "Choose notebook".
    this.notebookCaptionEl?.toggleClass("is-hidden", !notebook);
    // Without a notebook there is nothing to ask: the middle of the sidebar offers to select one.
    this.footerEl?.toggleClass("is-hidden", !notebook);
    this.saveNotebookEl?.toggle(notebook !== undefined);
    if (this.turnCount === 0 && !this.abort) this.renderEmpty();
    this.renderStatus();
    // Without a notebook the chat is the default tab.
    if (!this.hasNotebook()) this.tab = "chat";
    this.sourcesPanel?.refresh(scope === "sources");
    this.studioPanel?.refresh(scope === "studio");
    this.showTab();
    this.renderChips();
    this.renderControls();
  }

  // The tabs

  private hasNotebook(): boolean {
    return this.plugin.session.isSignedIn() && this.plugin.settings.notebook !== undefined;
  }

  private selectTab(tab: SidebarTab): void {
    this.tab = tab;
    this.showTab();
    if (tab === "chat") this.inputEl?.focus();
  }

  /** Gives the chosen tab the sidebar's height and hides the other two. */
  private showTab(): void {
    const feed = this.feedEl;
    const chatWasShown = this.chatPaneEl ? !this.chatPaneEl.hasClass("is-hidden") : false;
    if (feed && chatWasShown && this.tab !== "chat") this.feedScroll = feed.scrollTop;
    this.sourcesPanel?.setActive(this.tab === "sources");
    this.studioPanel?.setActive(this.tab === "studio");
    this.chatPaneEl?.toggleClass("is-hidden", this.tab !== "chat");
    if (feed && !chatWasShown && this.tab === "chat" && this.feedScroll !== null) feed.scrollTop = this.feedScroll;
    this.renderTabs();
  }

  /** The tab bar: the three tabs, with the counts that are known, and the chosen tab's actions at its end. */
  private renderTabs(): void {
    const el = this.tabsEl;
    if (!el) return;
    el.empty();
    el.toggleClass("is-hidden", !this.hasNotebook());
    if (!this.hasNotebook()) return;
    const tab = (id: SidebarTab, label: string, tip: string, count: number | null): void => {
      const button = el.createEl("button", { cls: "extendlm-tab", attr: { role: "tab", "aria-selected": String(this.tab === id), "aria-label": tip, "data-tab": id } });
      button.toggleClass("is-active", this.tab === id);
      button.createSpan({ text: label });
      if (count !== null) button.createSpan({ cls: "extendlm-badge", text: String(count) });
      button.addEventListener("click", () => this.selectTab(id));
    };
    tab("sources", t("sources_title"), t("sources_show"), this.sourcesPanel?.count() ?? null);
    tab("chat", t("chat_section"), t("chat_show"), null);
    tab("studio", t("studio_title"), t("studio_show"), this.studioPanel?.count() ?? null);

    const actions = el.createDiv({ cls: "extendlm-tabs-actions" });
    if (this.tab === "sources") this.sourcesPanel?.renderActions(actions);
    else if (this.tab === "studio") this.studioPanel?.renderActions(actions);
    else {
      const newChat = actions.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": t("chat_new") } });
      setIcon(newChat.createSpan({ cls: "extendlm-button-icon" }), "message-square-plus");
      newChat.createSpan({ text: t("chat_new") });
      newChat.addEventListener("click", () => void this.newChat());
      const icon = (name: string, label: string, work: () => void): void => {
        const button = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
        setIcon(button, name);
        button.addEventListener("click", work);
      };
      icon("history", t("command_restore_chat"), () => void this.restoreFromNotebook());
      icon("save-all", t("command_save_chat"), () => void this.saveAsNote());
    }
  }

  renderStatus(): void {
    if (this.statusEl) renderStatus(this.statusEl, this.plugin);
  }

  /** Puts text into the question box, for "ask about selection". */
  prefill(text: string): void {
    if (!this.inputEl) return;
    this.inputEl.value = text.slice(0, QUESTION_MAX_CHARS);
    this.selectTab("chat");
  }

  // The feed

  /** Clearing a conversation removes it from the sidebar for good, so it is asked first. */
  private async newChat(): Promise<void> {
    if (this.turnCount > 0 && !(await confirm(this.app, { title: t("chat_clear_title"), text: t("chat_clear_text"), confirmLabel: t("chat_clear_button") }))) return;
    this.abort?.abort();
    const notebookId = this.plugin.settings.notebook?.id;
    if (notebookId !== undefined) void this.plugin.forgetChat(notebookId);
    this.conversation = null;
    this.turnCount = 0;
    this.turns = [];
    this.renderEmpty();
  }

  /**
   * Loads the notebook's latest conversation from Gemini Notebook, the one the browser shows. The next
   * question continues it. What the sidebar shows is replaced, so that is asked first.
   */
  async restoreFromNotebook(): Promise<void> {
    if (this.abort || this.loadingChat) return;
    this.loadingChat = true;
    this.plugin.setActivity(t("chat_restore_loading"));
    try {
      const loaded = await this.plugin.notebookChat();
      // The notebook was switched while the conversation was read.
      if (loaded.notebookId !== this.shownNotebookId) return;
      if (loaded.turns.length === 0) {
        new Notice(t("chat_restore_none"));
        return;
      }
      const shown = { conversationId: this.conversation?.notebookId === loaded.notebookId ? this.conversation.id : undefined, turns: this.turns };
      if (sameChat(shown, loaded)) {
        new Notice(t("chat_restore_same"));
        return;
      }
      if (this.turns.length > 0 && !(await confirm(this.app, { title: t("chat_restore_title"), text: t("chat_restore_text"), confirmLabel: t("chat_restore_button") }))) return;
      if (this.abort || loaded.notebookId !== this.shownNotebookId) return;
      this.showTurns(loaded.notebookId, loaded.conversationId, loaded.turns);
      await this.plugin.replaceChat(loaded.notebookId, loaded.conversationId, loaded.turns);
      this.selectTab("chat");
      new Notice(tCount("chat_restored", loaded.turns.length));
    } catch (error) {
      this.plugin.report(error);
    } finally {
      this.loadingChat = false;
      this.plugin.setActivity(null);
    }
  }

  /** Writes the conversation on screen into a new note. */
  async saveAsNote(): Promise<void> {
    if (this.turns.length === 0) {
      new Notice(t("chat_save_none"));
      return;
    }
    await this.saveTurns(this.turns);
  }

  private async saveTurns(turns: readonly SavedTurn[], name?: string): Promise<void> {
    try {
      const path = await this.plugin.saveChat(turns, name);
      if (path !== null) new Notice(t("chat_saved", { path }));
    } catch (error) {
      this.plugin.report(error);
    }
  }

  /** Puts a conversation on screen in place of the one that is there. */
  private showTurns(notebookId: string, conversationId: string | undefined, turns: readonly SavedTurn[]): void {
    this.conversation = { notebookId, id: conversationId };
    this.turnCount = 0;
    this.turns = [...turns];
    this.renderEmpty();
    // It opens at its newest answer, as it was left.
    void Promise.all(turns.map((turn) => this.renderAnswer(this.addTurn(turn.question).bodyEl, turn))).then(() => this.scrollToNewest());
  }

  /** Goes to the end of the conversation; right after the sidebar opens that has to wait until it is laid out. */
  private scrollToNewest(tries = 40): void {
    const feed = this.feedEl;
    if (!feed) return;
    if (feed.clientHeight > 0) feed.scrollTop = feed.scrollHeight;
    else if (tries > 0) window.setTimeout(() => this.scrollToNewest(tries - 1), 50);
  }

  /** Shows the chat kept for the notebook, or the empty state. */
  private restoreChat(): void {
    this.abort?.abort();
    this.conversation = null;
    this.turnCount = 0;
    this.turns = [];
    this.renderEmpty();
    const notebookId = this.shownNotebookId;
    if (notebookId === undefined || !this.feedEl) return;
    const saved = this.plugin.savedChat(notebookId);
    if (saved.turns.length > 0) this.showTurns(notebookId, saved.conversationId, saved.turns);
  }

  private renderEmpty(): void {
    if (!this.feedEl) return;
    this.feedEl.empty();
    const empty = this.feedEl.createDiv({ cls: "extendlm-empty" });
    if (!this.hasNotebook()) {
      setIcon(empty.createDiv({ cls: "extendlm-empty-icon" }), "book-open");
      empty.createDiv({ cls: "extendlm-empty-title", text: t("chat_no_notebook_title") });
      empty.createDiv({ cls: "extendlm-muted", text: t("chat_no_notebook") });
      const select = empty.createEl("button", { cls: "mod-cta extendlm-select-notebook", text: t("chat_select_notebook") });
      select.addEventListener("click", () => void this.plugin.chooseNotebook().catch((error: unknown) => this.plugin.report(error)));
      return;
    }
    setIcon(empty.createDiv({ cls: "extendlm-empty-icon" }), "message-circle");
    empty.createDiv({ cls: "extendlm-empty-title", text: t("chat_empty_title") });
    empty.createDiv({ cls: "extendlm-muted", text: t("chat_empty") });
  }

  private addTurn(question: string): Turn {
    const feed = this.feedEl;
    if (!feed) throw new Error("The sidebar is not open");
    if (this.turnCount === 0) feed.empty();
    this.turnCount++;
    const questionEl = feed.createDiv({ cls: "extendlm-bubble extendlm-question", text: question });
    const bodyEl = feed.createDiv({ cls: "extendlm-bubble extendlm-answer is-pending" });
    // A spinner beside the words, so a long wait reads as work in progress.
    const waiting = bodyEl.createDiv({ cls: "extendlm-thinking" });
    waiting.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
    const statusEl = waiting.createSpan({ cls: "extendlm-muted", text: t("chat_thinking") });
    feed.scrollTop = feed.scrollHeight;
    return { question, questionEl, bodyEl, statusEl };
  }

  private async renderAnswer(body: HTMLElement, turn: SavedTurn): Promise<void> {
    const notebookId = this.shownNotebookId;
    body.empty();
    body.removeClass("is-pending");
    const answer = body.createDiv({ cls: "extendlm-answer-text markdown-rendered" });
    await MarkdownRenderer.render(this.app, turn.answer, answer, "", this);
    const refs = new Map<number, { files: TFile[]; quote: string }>();
    if (turn.citations.length > 0) {
      const details = body.createEl("details", { cls: "extendlm-citations" });
      details.createEl("summary", { text: tCount("chat_sources", turn.citations.length) });
      for (const citation of turn.citations) {
        const row = details.createDiv({ cls: "extendlm-citation" });
        const files = new Set<TFile>();
        const { sent, sentNotes } = this.plugin.settings;
        for (const id of citation.sourceIds ?? []) {
          if (!notebookId) continue;
          const path = linkedPath(sent, notebookId, id) ?? linkedPath(sentNotes, notebookId, id);
          const file = path && this.app.vault.getFileByPath(path);
          if (file) files.add(file);
        }
        if (files.size) {
          refs.set(citation.number, { files: [...files], quote: citation.quote });
          row.createEl("strong", { text: "[" + citation.number + "] " });
          for (const file of files) {
            const link = row.createEl("button", { cls: "extendlm-cite-link", text: file.basename, attr: { "aria-label": file.path } });
            link.addEventListener("click", () => void openCitation(this.app, file, citation.quote).catch((error: unknown) => this.plugin.report(error)));
          }
        } else row.createEl("strong", { text: "[" + citation.number + "] " + citation.title });
        if (citation.quote) row.createSpan({ text: " " + citation.quote });
      }
      linkCitationMarkers(answer, refs, (file, quote) => void openCitation(this.app, file, quote).catch((error: unknown) => this.plugin.report(error)));
    }
    const lines = [...new Map(turn.citations.filter((citation) => citation.title).map((citation) => [citation.number, "[" + citation.number + "] " + citation.title])).values()];
    const full = lines.length ? turn.answer + "\n\n" + lines.join("\n") : turn.answer;
    const actions = body.createDiv({ cls: "extendlm-answer-actions" });
    const copy = actions.createEl("button", { text: t("common_copy") });
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(full).then(() => new Notice(t("common_copied")));
    });
    const insert = actions.createEl("button", { text: t("chat_insert") });
    insert.addEventListener("click", () => {
      const from = this.activeNote()?.path ?? "";
      const sources = turn.citations.map((citation) => {
        const links = refs.get(citation.number)?.files.map((file) => this.app.fileManager.generateMarkdownLink(file, from).replace(/^!/, ""));
        return "[" + citation.number + "] " + (links?.join(", ") || citation.title);
      });
      void this.insertIntoNote(sources.length ? turn.answer + "\n\n" + sources.join("\n") : turn.answer);
    });
    // Only this question and its answer, in a note named after the question.
    const save = actions.createEl("button", { text: t("chat_save_turn"), attr: { "aria-label": t("chat_save_turn_tip") } });
    save.addEventListener("click", () => void this.saveTurns([turn], turn.question.replace(/\s+/g, " ").trim().slice(0, TURN_NOTE_NAME_CHARS)));
  }

  /** What went wrong, what to do, and a way to ask again. */
  private renderProblem(turn: Turn, error: unknown): void {
    const body = turn.bodyEl;
    body.empty();
    body.removeClass("is-pending");
    body.addClass("is-error");
    body.createDiv({ cls: "extendlm-problem", text: describeError(error) });
    const help = errorHelp(error);
    if (help) body.createDiv({ cls: "extendlm-muted", text: help });
    const retry = body.createDiv({ cls: "extendlm-answer-actions" }).createEl("button", { text: t("chat_retry") });
    retry.addEventListener("click", () => {
      if (this.abort || !this.inputEl) return;
      this.inputEl.value = turn.question;
      void this.ask();
    });
  }

  // The footer

  private activeNote(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    return file instanceof TFile && file.extension === "md" ? file : null;
  }

  /** An @ counts as "add a file" only where a word starts, so an e-mail address can still be typed. */
  private startsWord(): boolean {
    const input = this.inputEl;
    if (!input) return false;
    const before = input.value.slice(0, input.selectionStart ?? 0);
    return before === "" || /\s$/.test(before);
  }

  private async addContextFile(): Promise<void> {
    const file = await pickVaultFile(this.app, t("chat_context_pick"), isSendable);
    if (file && !this.contextFiles.some((candidate) => candidate.path === file.path)) this.contextFiles.push(file);
    this.renderChips();
    this.inputEl?.focus();
  }

  /** The "Sources" links of the Chat and Studio tabs say what is chosen now. */
  renderSourceLinks(): void {
    this.renderChips();
    this.studioPanel?.renderSourcesLink();
  }

  private renderChips(): void {
    const chips = this.chipsEl;
    if (!chips) return;
    chips.empty();
    // Which of the notebook's sources the answer may use; a click opens the dialog that chooses them.
    renderSourcesLink(chips, this.plugin);
    const note = this.activeNote();
    const on = this.plugin.settings.includeActiveNote;
    const include = chips.createEl("button", { cls: "extendlm-chip" });
    setIcon(include.createSpan({ cls: "extendlm-button-icon" }), on ? "check" : "plus");
    include.createSpan({ cls: "extendlm-chip-label", text: note ? t("chat_include_note_named", { title: note.basename }) : t("chat_include_note") });
    include.toggleClass("is-on", on);
    include.setAttr("aria-pressed", String(on));
    // What the switch does, as the browser's own tooltip: it shows on hover without any setup.
    include.setAttr("title", t("chat_include_note_hint"));
    include.addEventListener("click", () => {
      this.plugin.settings.includeActiveNote = !this.plugin.settings.includeActiveNote;
      void this.plugin.saveSettings();
      this.renderChips();
    });
    for (const file of this.contextFiles) {
      const chip = chips.createEl("button", { cls: "extendlm-chip is-on", text: file.basename + " ×", attr: { "aria-label": t("chat_context_remove", { title: file.basename }) } });
      chip.addEventListener("click", () => {
        this.contextFiles = this.contextFiles.filter((candidate) => candidate !== file);
        this.renderChips();
      });
    }
    const add = chips.createEl("button", { cls: "extendlm-chip extendlm-chip-add", text: t("chat_add_file"), attr: { "aria-label": t("chat_context_pick") } });
    add.addEventListener("click", () => void this.addContextFile());
  }

  private renderControls(): void {
    const busy = this.abort !== null;
    this.askButton?.setText(busy ? t("common_cancel") : t("chat_ask"));
    this.askButton?.toggleClass("mod-cta", !busy);
    if (this.inputEl) this.inputEl.disabled = busy;
  }

  /** The files a question brings along: the open note when that is switched on, and the ones picked with @. */
  private filesForQuestion(): TFile[] {
    const files = [...this.contextFiles.filter((file) => this.app.vault.getAbstractFileByPath(file.path) === file)];
    const note = this.plugin.settings.includeActiveNote ? this.activeNote() : null;
    if (note && !files.some((file) => file.path === note.path)) files.unshift(note);
    return files;
  }

  private async ask(): Promise<void> {
    const input = this.inputEl;
    const question = input?.value.trim() ?? "";
    if (!input || !question || this.abort) return;
    const abort = new AbortController();
    this.abort = abort;
    input.value = "";
    const turn = this.addTurn(question);
    this.renderControls();
    try {
      const result = await this.plugin.askNotebook(question, (notebookId) => (this.conversation?.notebookId === notebookId ? this.conversation.id : undefined), {
        signal: abort.signal,
        files: this.filesForQuestion(),
        onStatus: (status) => {
          turn.statusEl?.setText(status);
          this.plugin.setActivity(status);
        },
      });
      this.conversation = { notebookId: result.notebookId, id: result.answer.conversationId };
      const saved = toSavedTurn(question, result.answer, result.titles, (id) => citationId(this.plugin.settings.sent, result.notebookId, id));
      await this.renderAnswer(turn.bodyEl, saved);
      this.turns.push(saved);
      await this.plugin.rememberTurn(result.notebookId, result.answer.conversationId, saved);
    } catch (error) {
      if (isMcpError(error) && error.kind === "cancelled") {
        // Restore a draft only in the conversation that started it. New chat and notebook switches
        // already removed the turn.
        if (this.feedEl && turn.bodyEl.parentElement === this.feedEl) {
          turn.questionEl.remove();
          turn.bodyEl.remove();
          this.turnCount--;
          if (!this.turnCount) this.renderEmpty();
          if (!input.value) input.value = question;
        }
      } else this.renderProblem(turn, error);
    } finally {
      this.abort = null;
      this.plugin.setActivity(null);
      this.renderControls();
      if (this.feedEl) this.feedEl.scrollTop = this.feedEl.scrollHeight;
    }
  }

  /** At the cursor of the note that was last in use; without an open editor, at the end of the active note. */
  private async insertIntoNote(markdown: string): Promise<void> {
    const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
    const view = leaf?.view instanceof MarkdownView ? leaf.view : null;
    if (view?.file && view.getMode() === "source") {
      view.editor.replaceSelection(markdown + "\n");
      new Notice(t("chat_inserted", { title: view.file.basename }));
      return;
    }
    const file = view?.file ?? this.activeNote();
    if (!file) {
      new Notice(t("chat_no_note"));
      return;
    }
    await this.app.vault.append(file, "\n\n" + markdown + "\n");
    new Notice(t("chat_inserted", { title: file.basename }));
  }
}
