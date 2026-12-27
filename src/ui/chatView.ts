// The sidebar: the notebook in use, a chat with it, and the option to bring the open note along.

import { ItemView, MarkdownRenderer, MarkdownView, Notice, setIcon, setTooltip, TFile, type WorkspaceLeaf } from "obsidian";

import { citationLines } from "../answerText";
import { CHAT_VIEW_TYPE, EXTENSION_URL } from "../config";
import { t, tCount } from "../i18n";
import type ExtendLMPlugin from "../main";
import { normalizeMath } from "../mathText";
import type { Answer } from "../mcp/api";
import { isMcpError } from "../mcp/errors";
import { describeError } from "../messages";
import { notebookLabel } from "../settings";

const QUESTION_MAX_CHARS = 10_000;
const QUOTE_MAX_CHARS = 260;

interface Turn {
  question: string;
  bodyEl: HTMLElement;
  statusEl: HTMLElement | null;
}

export class ChatView extends ItemView {
  private turnCount = 0;
  /** The conversation continues only within the notebook it started in. */
  private conversation: { notebookId: string; id: string | undefined } | null = null;
  private abort: AbortController | null = null;
  private shownNotebookId: string | undefined;

  private notebookButton: HTMLButtonElement | null = null;
  private bannerEl: HTMLElement | null = null;
  private feedEl: HTMLElement | null = null;
  private chipEl: HTMLButtonElement | null = null;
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
    this.notebookButton = header.createEl("button", { cls: "extendlm-notebook-button" });
    this.registerDomEvent(this.notebookButton, "click", () => void this.plugin.chooseNotebook().catch((error: unknown) => this.plugin.report(error)));
    const newChat = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("chat_new") } });
    setIcon(newChat, "plus");
    this.registerDomEvent(newChat, "click", () => this.reset());

    this.bannerEl = root.createDiv({ cls: "extendlm-banner" });
    this.feedEl = root.createDiv({ cls: "extendlm-feed" });

    const footer = root.createDiv({ cls: "extendlm-footer" });
    this.chipEl = footer.createEl("button", { cls: "extendlm-chip" });
    setTooltip(this.chipEl, t("chat_include_note_hint"));
    this.registerDomEvent(this.chipEl, "click", () => {
      this.plugin.settings.includeActiveNote = !this.plugin.settings.includeActiveNote;
      void this.plugin.saveSettings();
      this.renderChip();
    });
    this.inputEl = footer.createEl("textarea", { cls: "extendlm-input", attr: { placeholder: t("chat_placeholder"), rows: "3", maxlength: String(QUESTION_MAX_CHARS) } });
    this.registerDomEvent(this.inputEl, "keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      void this.ask();
    });
    this.askButton = footer.createEl("button", { cls: "mod-cta extendlm-ask" });
    this.registerDomEvent(this.askButton, "click", () => {
      if (this.abort) this.abort.abort();
      else void this.ask();
    });

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.renderChip()));
    this.refresh();
  }

  override async onClose(): Promise<void> {
    this.abort?.abort();
  }

  /** Brings the header, the sign-in notice and the controls up to date; called when the plugin's state changes. */
  refresh(): void {
    const notebook = this.plugin.settings.notebook;
    if (notebook?.id !== this.shownNotebookId) {
      this.shownNotebookId = notebook?.id;
      this.reset();
    }
    this.notebookButton?.setText(notebook ? notebookLabel(notebook, t("notebook_untitled")) : t("chat_choose_notebook"));
    this.renderBanner();
    this.renderChip();
    this.renderControls();
    if (this.turnCount === 0) this.renderEmpty();
  }

  /** Puts text into the question box, for "ask about selection". */
  prefill(text: string): void {
    if (!this.inputEl) return;
    this.inputEl.value = text.slice(0, QUESTION_MAX_CHARS);
    this.inputEl.focus();
  }

  private reset(): void {
    this.abort?.abort();
    this.conversation = null;
    this.turnCount = 0;
    this.renderEmpty();
  }

  private renderEmpty(): void {
    if (!this.feedEl) return;
    this.feedEl.empty();
    this.feedEl.createDiv({ cls: "extendlm-empty", text: t("chat_empty") });
  }

  private renderBanner(): void {
    const banner = this.bannerEl;
    if (!banner) return;
    banner.empty();
    const signedIn = this.plugin.session.isSignedIn();
    banner.toggleClass("is-hidden", signedIn);
    if (signedIn) return;
    banner.createDiv({ text: t("chat_signed_out") });
    banner.createDiv({ text: t("chat_requires_extension"), cls: "extendlm-muted" });
    const actions = banner.createDiv({ cls: "extendlm-banner-actions" });
    const signIn = actions.createEl("button", { cls: "mod-cta", text: t("command_sign_in") });
    signIn.addEventListener("click", () => void this.plugin.signIn());
    actions.createEl("a", { text: t("chat_get_extension"), href: EXTENSION_URL });
  }

  private renderChip(): void {
    const chip = this.chipEl;
    if (!chip) return;
    const note = this.activeNote();
    const on = this.plugin.settings.includeActiveNote;
    chip.setText(note ? t("chat_include_note_named", { title: note.basename }) : t("chat_include_note"));
    chip.toggleClass("is-on", on);
    chip.setAttr("aria-pressed", String(on));
  }

  private renderControls(): void {
    const busy = this.abort !== null;
    this.askButton?.setText(busy ? t("common_cancel") : t("chat_ask"));
    this.askButton?.toggleClass("mod-cta", !busy);
    if (this.inputEl) this.inputEl.disabled = busy;
  }

  private activeNote(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    return file instanceof TFile && file.extension === "md" ? file : null;
  }

  private addTurn(question: string): Turn {
    const feed = this.feedEl;
    if (!feed) throw new Error("The chat is not open");
    if (this.turnCount === 0) feed.empty();
    this.turnCount++;
    feed.createDiv({ cls: "extendlm-bubble extendlm-question", text: question });
    const bodyEl = feed.createDiv({ cls: "extendlm-bubble extendlm-answer is-pending" });
    const statusEl = bodyEl.createDiv({ cls: "extendlm-muted", text: t("chat_thinking") });
    feed.scrollTop = feed.scrollHeight;
    return { question, bodyEl, statusEl };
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
        includeFile: this.plugin.settings.includeActiveNote ? this.activeNote() : null,
        onStatus: (status) => turn.statusEl?.setText(status),
      });
      this.conversation = { notebookId: result.notebookId, id: result.answer.conversationId };
      await this.showAnswer(turn, result.answer, result.titles);
    } catch (error) {
      turn.bodyEl.empty();
      turn.bodyEl.removeClass("is-pending");
      turn.bodyEl.addClass("is-error");
      turn.bodyEl.setText(describeError(error));
      // A cancelled question goes back into the box.
      if (isMcpError(error) && error.kind === "cancelled" && !input.value) input.value = question;
    } finally {
      this.abort = null;
      this.renderControls();
      if (this.feedEl) this.feedEl.scrollTop = this.feedEl.scrollHeight;
    }
  }

  private async showAnswer(turn: Turn, answer: Answer, titles: ReadonlyMap<string, string>): Promise<void> {
    const body = turn.bodyEl;
    body.empty();
    body.removeClass("is-pending");
    const markdown = normalizeMath(answer.text);
    const lines = citationLines(answer, titles);
    await MarkdownRenderer.render(this.app, markdown, body.createDiv({ cls: "extendlm-answer-text markdown-rendered" }), "", this);

    if (answer.citations.length > 0) {
      const details = body.createEl("details", { cls: "extendlm-citations" });
      details.createEl("summary", { text: tCount("chat_sources", answer.citations.length) });
      for (const citation of [...answer.citations].sort((a, b) => a.number - b.number)) {
        const title = citation.sourceIds.map((id) => titles.get(id)).find((name) => !!name) ?? "";
        const row = details.createDiv({ cls: "extendlm-citation" });
        row.createEl("strong", { text: "[" + citation.number + "] " + title });
        const quote = citation.text?.trim();
        if (quote) row.createSpan({ text: " " + (quote.length > QUOTE_MAX_CHARS ? quote.slice(0, QUOTE_MAX_CHARS) + "…" : quote) });
      }
    }

    const full = lines.length ? markdown + "\n\n" + lines.join("\n") : markdown;
    const actions = body.createDiv({ cls: "extendlm-answer-actions" });
    const copy = actions.createEl("button", { text: t("common_copy") });
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(full).then(() => new Notice(t("common_copied")));
    });
    const insert = actions.createEl("button", { text: t("chat_insert") });
    insert.addEventListener("click", () => void this.insertIntoNote(full));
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
