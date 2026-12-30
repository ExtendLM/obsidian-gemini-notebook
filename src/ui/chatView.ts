// The sidebar: the notebook in use, the status of the way to the browser, and three tabs that each take the
// rest of its height: the notebook's sources, a chat with it that can bring the open note and other files
// along, and its Studio items.

import { ItemView, MarkdownRenderer, MarkdownView, Notice, setIcon, TFile, type WorkspaceLeaf } from "obsidian";

import { CHAT_VIEW_TYPE } from "../config";
import { t, tCount } from "../i18n";
import type ExtendLMPlugin from "../main";
import { isSendable } from "../main";
import { uniqueAccounts } from "../accounts";
import { hasLaterTurns } from "../chatSync";
import { showChatSync } from "./chatSyncModal";
import { hasFullerQuotes, sameChat, shortQuote, toSavedTurn, turnMarkdown, wholeChatTurns } from "../chatTurns";
import { CHAT_TURNS } from "../notebookSave";
import type { Account } from "../mcp/api";
import { isMcpError } from "../mcp/errors";
import { describeError, errorHelp } from "../messages";
import { MAX_SAVED_TURNS, notebookLabel, type SavedTurn } from "../settings";
import { citationId, linkedPath } from "../sync";
import { CitationModal } from "./citationModal";
import { linkCitationMarkers, type CitationLink } from "./citations";
import { confirm } from "./confirmModal";
import { pickVaultFile } from "./fileSuggest";
import { accountLabel } from "./pickers";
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
  /** The sidebar was drawn once: from then on a new notebook id means the user selected one. */
  private drawn = false;
  /** A notebook whose conversation is to be loaded once the loading in progress ends. */
  private chatLoadWanted: string | undefined;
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
  /**
   * The chat is at its newest end and stays there: when the space for it shrinks (the status area gains a
   * line while a question is answered) or the newest answer grows, it follows. Scrolling up lets go of it.
   */
  private atEnd = true;
  /** Where the chat was scrolled to when that was last reported, to tell scrolling up from the rest. */
  private feedTop = 0;
  private feedWatch: ResizeObserver | null = null;
  private watchedAnswer: HTMLElement | null = null;
  private tabsEl: HTMLElement | null = null;
  private chatPaneEl: HTMLElement | null = null;
  private feedEl: HTMLElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private chatActionsEl: HTMLElement | null = null;
  /** What the row of chat actions was drawn for: it is drawn again when this changes. */
  private chatActionsKey = "";
  /** Which of the two buttons for the whole conversation waits while its earlier turns are read. */
  private wholeBusy: "insert" | "save" | null = null;
  private accountEl: HTMLElement | null = null;
  /** The browser's Google accounts; null until they were read. */
  private accounts: Account[] | null = null;
  private loadingAccounts = false;
  private accountsShown = "";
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

    // The Google account in use, at the top right: every action below works in it. The button reads the
    // browser's accounts again, for one that was signed in or out since; the gauge shows what the account's
    // Gemini Notebook plan allows and how much of it is used; the gear opens the plugin's settings.
    const accountRow = root.createDiv({ cls: "extendlm-account-row" });
    this.accountEl = accountRow.createSpan({ cls: "extendlm-account" });
    const reloadAccounts = accountRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("account_refresh") } });
    setIcon(reloadAccounts, "refresh-cw");
    this.registerDomEvent(reloadAccounts, "click", () => void this.loadAccounts(true));
    const limits = accountRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("limits_tip") } });
    setIcon(limits, "gauge");
    this.registerDomEvent(limits, "click", () => this.plugin.showLimits());
    const settings = accountRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("settings_open") } });
    setIcon(settings, "settings");
    this.registerDomEvent(settings, "click", () => this.plugin.openSettings());

    const header = root.createDiv({ cls: "extendlm-chat-header" });
    // The notebook in use reads as a selector; the "+" next to it makes a new notebook.
    this.notebookButton = header.createEl("button", { cls: "extendlm-notebook-button", attr: { "aria-label": t("command_choose_notebook") } });
    this.notebookCaptionEl = this.notebookButton.createSpan({ cls: "extendlm-notebook-caption", text: t("settings_notebook_name") });
    this.notebookLabelEl = this.notebookButton.createSpan({ cls: "extendlm-notebook-label" });
    setIcon(this.notebookButton.createSpan({ cls: "extendlm-notebook-chevron" }), "chevrons-up-down");
    this.registerDomEvent(this.notebookButton, "click", () => void this.plugin.chooseNotebook().catch((error: unknown) => this.plugin.report(error)));
    // The list behind the selector is read at most every five minutes; this reads it now.
    const reloadNotebooks = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("notebooks_refresh") } });
    setIcon(reloadNotebooks, "refresh-cw");
    this.registerDomEvent(reloadNotebooks, "click", () => {
      if (reloadNotebooks.disabled) return;
      reloadNotebooks.disabled = true;
      void this.plugin
        .reloadNotebooks()
        .catch((error: unknown) => this.plugin.report(error))
        .finally(() => (reloadNotebooks.disabled = false));
    });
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
    const feed = this.feedEl;
    this.registerDomEvent(feed, "scroll", () => {
      // Hidden with its tab it has no place: what it was before stays.
      if (feed.clientHeight === 0) return;
      // Only the reader lets go of the end, by scrolling up. Being short of the end is not enough: the scroll
      // that brought the chat there can be reported after the room for the chat has already changed.
      if (feed.scrollHeight - feed.clientHeight - feed.scrollTop < 8) this.atEnd = true;
      else if (feed.scrollTop < this.feedTop - 1) this.atEnd = false;
      this.feedTop = feed.scrollTop;
    });
    this.feedWatch = new ResizeObserver(() => {
      if (this.atEnd && feed.clientHeight > 0) feed.scrollTop = feed.scrollHeight;
    });
    this.feedWatch.observe(feed);
    this.register(() => this.feedWatch?.disconnect());

    const footer = chatPane.createDiv({ cls: "extendlm-footer" });
    this.footerEl = footer;
    // What can be done with the whole conversation, above the field for the next question.
    this.chatActionsEl = footer.createDiv({ cls: "extendlm-chat-actions is-hidden" });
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
      // What the sidebar kept for the notebook is there at once.
      this.restoreChat();
      // A notebook that was just selected then shows its latest conversation from Gemini Notebook, without a
      // click. Not when the sidebar opens on the notebook it already had: nothing was selected then.
      if (notebook && this.drawn) void this.restoreFromNotebook(true);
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
    // The accounts are read once the user is signed in, and forgotten when they sign out.
    if (!signedIn) this.accounts = null;
    else if (this.accounts === null) void this.loadAccounts(false);
    this.renderAccounts();
    this.drawn = true;
  }

  // The account

  /** Reads the browser's Google accounts; a failure is shown only when the user asked for the reading. */
  private async loadAccounts(asked: boolean): Promise<void> {
    if (this.loadingAccounts || !this.plugin.session.isSignedIn()) return;
    this.loadingAccounts = true;
    try {
      this.accounts = uniqueAccounts(await this.plugin.googleAccounts(asked));
    } catch (error) {
      if (asked) this.plugin.report(error);
    } finally {
      this.loadingAccounts = false;
      this.renderAccounts();
    }
  }

  /** The list of accounts with the one in use selected. Drawn again only when either changed. */
  private renderAccounts(): void {
    const el = this.accountEl;
    if (!el) return;
    const accounts = this.accounts;
    const current = accounts ? this.plugin.accountIn(accounts) : undefined;
    const shown = accounts === null ? "unread" : (current?.authUserId ?? "none") + "|" + accounts.map((account) => account.authUserId + ":" + (account.email ?? "")).join(",");
    if (shown === this.accountsShown) return;
    this.accountsShown = shown;
    el.empty();
    if (accounts === null) return;
    if (accounts.length === 0) {
      el.createSpan({ cls: "extendlm-muted", text: t("account_none") });
      return;
    }
    const select = el.createEl("select", { cls: "dropdown", attr: { "aria-label": t("account_label") } });
    for (const account of accounts) select.createEl("option", { value: account.authUserId, text: accountLabel(account) });
    // The number is a string and "0" is a valid one.
    if (current !== undefined) select.value = current.authUserId;
    this.registerDomEvent(select, "change", () => {
      const chosen = accounts.find((account) => account.authUserId === select.value);
      if (chosen) void this.plugin.useAccount(chosen).catch((error: unknown) => this.plugin.report(error));
    });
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
    this.renderChatActions();
  }

  /**
   * Loads the notebook's latest conversation from Gemini Notebook, the one the browser shows. The next
   * question continues it. What the sidebar shows is replaced, so the button asks first. "automatic" is the
   * loading that follows the selection of a notebook: it asks nothing, says nothing when there is nothing
   * to load, and leaves the sidebar alone when a question was asked in the meantime.
   */
  async restoreFromNotebook(automatic = false): Promise<void> {
    if (this.abort) return;
    if (this.loadingChat) {
      // Another notebook was selected while one is still being read: it gets its turn when that ends.
      if (automatic) this.chatLoadWanted = this.shownNotebookId;
      return;
    }
    this.loadingChat = true;
    this.chatLoadWanted = undefined;
    this.renderChatLoading();
    this.plugin.setActivity(t("chat_restore_loading"));
    const turnsAtStart = this.turnCount;
    try {
      const loaded = await this.plugin.notebookChat();
      // The notebook was switched while the conversation was read.
      if (loaded.notebookId !== this.shownNotebookId) return;
      if (loaded.turns.length === 0) {
        if (!automatic) new Notice(t("chat_restore_none"));
        return;
      }
      const shown = { conversationId: this.conversation?.notebookId === loaded.notebookId ? this.conversation.id : undefined, turns: this.turns };
      if (sameChat(shown, loaded)) {
        // The same conversation, but kept with only the beginning of each cited text: it takes the whole texts.
        if (hasFullerQuotes(this.turns, loaded.turns) && !this.abort && this.turnCount === turnsAtStart) {
          this.showTurns(loaded.notebookId, loaded.conversationId, loaded.turns);
          await this.plugin.replaceChat(loaded.notebookId, loaded.conversationId, loaded.turns);
        }
        if (!automatic) new Notice(t("chat_restore_same"));
        return;
      }
      if (automatic) {
        if (this.turnCount !== turnsAtStart) return;
      } else if (this.turns.length > 0 && !(await confirm(this.app, { title: t("chat_restore_title"), text: t("chat_restore_text"), confirmLabel: t("chat_restore_button") }))) return;
      if (this.abort || loaded.notebookId !== this.shownNotebookId) return;
      this.showTurns(loaded.notebookId, loaded.conversationId, loaded.turns);
      await this.plugin.replaceChat(loaded.notebookId, loaded.conversationId, loaded.turns);
      if (automatic) return;
      this.selectTab("chat");
      new Notice(tCount("chat_restored", loaded.turns.length));
    } catch (error) {
      // The automatic loading is a convenience: a failure there is not put in front of the user.
      if (!automatic) this.plugin.report(error);
    } finally {
      this.loadingChat = false;
      this.plugin.setActivity(null);
      this.renderChatLoading();
      const wanted = this.chatLoadWanted;
      this.chatLoadWanted = undefined;
      if (wanted !== undefined && wanted === this.shownNotebookId) void this.restoreFromNotebook(true);
    }
  }

  /** Writes the conversation on screen into a new note. */
  async saveAsNote(): Promise<void> {
    if (this.turns.length === 0) {
      new Notice(t("chat_save_none"));
      return;
    }
    try {
      const turns = await this.wholeChat("save");
      if (turns) await this.saveTurns(turns);
    } catch (error) {
      this.plugin.report(error);
    }
  }

  /**
   * Every turn of the conversation on screen. The sidebar keeps a conversation's newest turns; once it holds
   * that many there may be earlier ones, and they are read from Gemini Notebook while the button shows a
   * spinner. Null while such a read is already under way.
   */
  private async wholeChat(which: "insert" | "save"): Promise<readonly SavedTurn[] | null> {
    const notebookId = this.shownNotebookId;
    const shown = { conversationId: this.conversation?.id, turns: [...this.turns] };
    if (shown.turns.length < MAX_SAVED_TURNS || shown.conversationId === undefined) return shown.turns;
    if (this.wholeBusy) return null;
    this.wholeBusy = which;
    this.renderChatActions(true);
    try {
      const read = await this.plugin.notebookChat(CHAT_TURNS);
      return read.notebookId === notebookId ? wholeChatTurns(shown, read) : shown.turns;
    } finally {
      this.wholeBusy = null;
      this.renderChatActions(true);
    }
  }

  private async saveTurns(turns: readonly SavedTurn[], name?: string): Promise<void> {
    try {
      // The entire chat is kept in sync afterwards; one answer on its own is not.
      const path = await this.plugin.saveChat(turns, name, name === undefined ? this.conversation?.id : undefined);
      if (path !== null) new Notice(t("chat_saved", { path }) + (this.plugin.settings.chatNote?.path === path ? "\n" + t("chat_sync_saved") : ""));
    } catch (error) {
      this.plugin.report(error);
    }
  }

  /** Whether the chat shows a conversation of this notebook that Gemini Notebook knows, and is at rest. */
  followsConversation(notebookId: string): boolean {
    return this.shownNotebookId === notebookId && this.conversation?.notebookId === notebookId && this.conversation.id !== undefined && this.turns.length > 0 && !this.abort && !this.loadingChat;
  }

  /** Whether that conversation, read again, goes on after the last question shown here. */
  goesOnAfter(conversationId: string | undefined, turns: readonly Pick<SavedTurn, "question">[]): boolean {
    return this.conversation?.id === conversationId && hasLaterTurns(this.turns, turns);
  }

  /**
   * Auto sync: takes over the conversation on screen as Gemini Notebook holds it now, when questions were
   * asked in the browser since. Another conversation, or one that is being answered, is left alone.
   */
  async follow(loaded: { notebookId: string; conversationId: string | undefined; turns: readonly SavedTurn[] }): Promise<boolean> {
    if (!this.followsConversation(loaded.notebookId) || !this.goesOnAfter(loaded.conversationId, loaded.turns)) return false;
    this.showTurns(loaded.notebookId, loaded.conversationId, loaded.turns);
    await this.plugin.replaceChat(loaded.notebookId, loaded.conversationId, loaded.turns);
    return true;
  }

  /** Puts a conversation on screen in place of the one that is there. */
  private showTurns(notebookId: string, conversationId: string | undefined, turns: readonly SavedTurn[]): void {
    this.conversation = { notebookId, id: conversationId };
    this.turnCount = 0;
    this.turns = [...turns];
    this.renderChatActions();
    this.renderEmpty();
    // It opens at its newest answer, as it was left.
    void Promise.all(turns.map((turn) => this.renderAnswer(this.addTurn(turn.question).bodyEl, turn))).then(() => this.scrollToNewest());
  }

  /** Goes to the end of the conversation; right after the sidebar opens that has to wait until it is laid out. */
  private scrollToNewest(tries = 40): void {
    const feed = this.feedEl;
    if (!feed) return;
    this.atEnd = true;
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
    this.renderChatActions();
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
    if (this.loadingChat) {
      this.chatLoadingRow(empty);
      return;
    }
    setIcon(empty.createDiv({ cls: "extendlm-empty-icon" }), "message-circle");
    empty.createDiv({ cls: "extendlm-empty-title", text: t("chat_empty_title") });
    empty.createDiv({ cls: "extendlm-muted", text: t("chat_empty") });
  }

  private chatLoadingRow(container: HTMLElement): HTMLElement {
    const row = container.createDiv({ cls: "extendlm-thinking extendlm-chat-loading" });
    row.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
    row.createSpan({ cls: "extendlm-muted", text: t("chat_restore_loading") });
    return row;
  }

  /**
   * The spinner of a conversation that is being loaded from Gemini Notebook: in place of the empty chat, or
   * under the turns the sidebar already shows. Called when the loading starts and when it ends.
   */
  private renderChatLoading(): void {
    const feed = this.feedEl;
    if (!feed) return;
    for (const row of Array.from(feed.querySelectorAll(":scope > .extendlm-chat-loading"))) row.remove();
    if (this.turnCount === 0) {
      this.renderEmpty();
      return;
    }
    if (!this.loadingChat) return;
    this.chatLoadingRow(feed);
    feed.scrollTop = feed.scrollHeight;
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
    // The question that was just asked is what is seen, and stays so while its answer arrives and grows.
    this.atEnd = true;
    feed.scrollTop = feed.scrollHeight;
    if (this.watchedAnswer) this.feedWatch?.unobserve(this.watchedAnswer);
    this.watchedAnswer = bodyEl;
    this.feedWatch?.observe(bodyEl);
    return { question, questionEl, bodyEl, statusEl };
  }

  private async renderAnswer(body: HTMLElement, turn: SavedTurn): Promise<void> {
    const notebookId = this.shownNotebookId;
    body.empty();
    body.removeClass("is-pending");
    const answer = body.createDiv({ cls: "extendlm-answer-text markdown-rendered" });
    await MarkdownRenderer.render(this.app, turn.answer, answer, "", this);
    // A click on a citation shows the text it stands for, and where its source is in this vault when it came
    // from it. Only that: the source is not read, and no note or file is opened.
    const links = new Map<number, CitationLink>();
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
        const inVault = [...files][0];
        // The source as it is called here: the vault file's name when it came from this vault.
        const title = inVault?.basename || citation.title || t("notebook_untitled");
        if (citation.quote.trim() || inVault) {
          const show = (): void => new CitationModal(this.app, { title: citation.title || title, text: citation.quote, vaultPath: inVault?.path }).open();
          links.set(citation.number, { label: inVault?.path ?? title, open: show });
          row.createEl("strong", { text: "[" + citation.number + "] " });
          const link = row.createEl("button", { cls: "extendlm-cite-link", text: title, attr: { "aria-label": t("source_cited_show") } });
          link.addEventListener("click", show);
        } else row.createEl("strong", { text: "[" + citation.number + "] " + title });
        // The list has the beginning of the cited text; a click shows all of it.
        if (citation.quote) row.createSpan({ text: " " + shortQuote(citation.quote.replace(/\s+/g, " ").trim()) });
      }
      linkCitationMarkers(answer, links);
    }
    const lines = [...new Map(turn.citations.filter((citation) => citation.title).map((citation) => [citation.number, "[" + citation.number + "] " + citation.title])).values()];
    const full = lines.length ? turn.answer + "\n\n" + lines.join("\n") : turn.answer;
    const actions = body.createDiv({ cls: "extendlm-answer-actions" });
    const copy = actions.createEl("button", { text: t("common_copy") });
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(full).then(() => new Notice(t("common_copied")));
    });
    // Where it goes, as the browser's own tooltip: it shows on hover without any setup.
    const insert = actions.createEl("button", { text: t("chat_insert"), attr: { title: t("chat_insert_hint") } });
    insert.addEventListener("click", () => {
      const sources = this.sourceLines(turn, notebookId, this.activeNote()?.path ?? "");
      // The question goes into the note with its answer, as a callout above it.
      void this.insertIntoNote([turn], turnMarkdown(turn, sources), "answer").catch((error: unknown) => this.plugin.report(error));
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

  /** "Insert entire chat" and "Save entire chat": there once the conversation has a question with its answer. */
  private renderChatActions(again = false): void {
    const el = this.chatActionsEl;
    if (!el) return;
    const has = this.turns.length > 0;
    // The chat note that is kept in sync has its icon here, also while the chat is empty.
    const note = this.plugin.settings.chatNote;
    const syncOn = this.plugin.settings.chatSync;
    const key = [has, note?.path ?? "", syncOn].join("|");
    if (!again && key === this.chatActionsKey) return;
    this.chatActionsKey = key;
    el.empty();
    el.toggleClass("is-hidden", !has && !note);
    const button = (which: "insert" | "save", icon: string, label: string, tip: string, work: () => void): void => {
      // The words of the button say what it does; the browser's own tooltip says where the chat goes.
      const item = el.createEl("button", { cls: "extendlm-small-button", attr: which === "insert" ? { title: tip } : { "aria-label": tip } });
      // While the earlier turns of a long conversation are read, the button that was pressed turns and both wait.
      const mark = item.createSpan({ cls: "extendlm-button-icon" });
      if (this.wholeBusy === which) mark.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
      else setIcon(mark, icon);
      item.createSpan({ text: label });
      item.disabled = this.wholeBusy !== null;
      item.addEventListener("click", work);
    };
    if (has) {
      button("insert", "file-input", t("chat_insert_all"), t("chat_insert_all_tip"), () => void this.insertChat().catch((error: unknown) => this.plugin.report(error)));
      button("save", "save-all", t("chat_save_all"), t("command_save_chat"), () => void this.saveAsNote());
    }
    if (note) {
      // Lit while auto sync is on. Its dialog names the note and has the switch, "Sync now" and "Open note".
      const icon = el.createEl("button", { cls: "clickable-icon extendlm-chat-sync-icon", attr: { "aria-label": t(syncOn ? "chat_sync_note" : "chat_sync_stopped", { path: note.path }) } });
      setIcon(icon, "refresh-ccw-dot");
      icon.toggleClass("is-active", syncOn);
      icon.addEventListener("click", () => showChatSync(this.app, this.plugin));
    }
  }

  /** The chat note in sync or its switch changed. */
  syncChanged(): void {
    this.renderChatActions(true);
  }

  /** Files started or stopped being sent to a notebook: the Sources tab's "Importing…" follows. */
  importsChanged(): void {
    this.sourcesPanel?.renderImporting();
  }

  /** An answer's sources as lines for a note: one for each citation number, with links to the files of this vault. */
  private sourceLines(turn: SavedTurn, notebookId: string | undefined, from: string): string[] {
    const { sent, sentNotes } = this.plugin.settings;
    const lines = new Map<number, string>();
    for (const citation of turn.citations) {
      if (lines.has(citation.number)) continue;
      const links: string[] = [];
      for (const id of citation.sourceIds ?? []) {
        const path = notebookId ? (linkedPath(sent, notebookId, id) ?? linkedPath(sentNotes, notebookId, id)) : undefined;
        const file = path ? this.app.vault.getFileByPath(path) : null;
        const link = file ? this.app.fileManager.generateMarkdownLink(file, from).replace(/^!/, "") : "";
        if (link && !links.includes(link)) links.push(link);
      }
      lines.set(citation.number, "[" + citation.number + "] " + (links.join(", ") || citation.title));
    }
    return [...lines.values()];
  }

  /** Every question with its answer into the note, in the order they were asked. */
  private async insertChat(): Promise<void> {
    if (this.turns.length === 0) return;
    const notebookId = this.shownNotebookId;
    const turns = await this.wholeChat("insert");
    if (!turns || turns.length === 0) return;
    const from = this.activeNote()?.path ?? "";
    const markdown = turns.map((turn) => turnMarkdown(turn, this.sourceLines(turn, notebookId, from))).join("\n\n");
    await this.insertIntoNote(turns, markdown, "chat");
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
      this.renderChatActions();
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
      this.atEnd = true;
      if (this.feedEl) this.feedEl.scrollTop = this.feedEl.scrollHeight;
    }
  }

  /**
   * At the cursor of the note that was last in use; without an open editor, at the end of the active note.
   * A note that already has the answer is asked about first: inserting twice is rarely meant.
   */
  private async insertIntoNote(turns: readonly Pick<SavedTurn, "answer">[], markdown: string, what: "answer" | "chat"): Promise<void> {
    const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
    const view = leaf?.view instanceof MarkdownView ? leaf.view : null;
    const editing = view?.file && view.getMode() === "source" ? view : null;
    const file = view?.file ?? this.activeNote();
    if (!file) {
      new Notice(t("chat_no_note"));
      return;
    }
    const content = editing ? editing.editor.getValue() : await this.app.vault.cachedRead(file);
    const has = turns.some((turn) => turn.answer.trim() !== "" && content.includes(turn.answer.trim()));
    const again = t(what === "chat" ? "chat_insert_all_again_text" : "chat_insert_again_text", { title: file.basename });
    if (has && !(await confirm(this.app, { title: t("chat_insert_again_title"), text: again, confirmLabel: t("chat_insert_again_button") }))) return;
    // The note may have been closed while the question was open.
    if (editing?.file === file) {
      const editor = editing.editor;
      const cursor = editor.getCursor("from");
      // The question is a callout: it starts on a line of its own, after an empty one.
      const lead = cursor.ch > 0 ? "\n\n" : cursor.line > 0 && editor.getLine(cursor.line - 1).trim() ? "\n" : "";
      editor.replaceSelection(lead + markdown + "\n");
    } else {
      await this.app.vault.append(file, "\n\n" + markdown + "\n");
    }
    new Notice(t("chat_inserted", { title: file.basename }));
  }
}
