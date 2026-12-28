import { Component, MarkdownRenderer, Modal, type App } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import type { NotebookSource, SourceText } from "../mcp/api";
import { describeError, errorHelp } from "../messages";

/** Longer texts are shown from their beginning: rendering a whole book would freeze the window. */
const VIEW_MAX_CHARS = 200_000;

/** Shows the text Gemini Notebook holds for a source or a listed note, with a way to save it into the vault. */
export class SourceModal extends Modal {
  private readonly rendering = new Component();
  private closed = false;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
    private readonly source: NotebookSource,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.rendering.load();
    this.modalEl.addClass("extendlm-source-modal");
    this.setTitle(this.source.title || t("notebook_untitled"));
    const waiting = this.contentEl.createDiv({ cls: "extendlm-thinking" });
    waiting.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
    waiting.createSpan({ cls: "extendlm-muted", text: t("source_view_loading") });
    void this.plugin.sourceText(this.source.id).then(
      (text) => this.show(text),
      (error: unknown) => this.fail(error),
    );
  }

  override onClose(): void {
    this.closed = true;
    this.rendering.unload();
    this.contentEl.empty();
  }

  private async show(text: SourceText): Promise<void> {
    if (this.closed) return;
    const el = this.contentEl;
    el.empty();
    const actions = el.createDiv({ cls: "extendlm-source-modal-actions" });
    const save = actions.createEl("button", { cls: "mod-cta", text: t("source_save") });
    save.addEventListener("click", () => {
      save.disabled = true;
      void this.plugin.saveSource(this.source, text).then(
        (path) => (path === null ? void (save.disabled = false) : this.close()),
        (error: unknown) => {
          save.disabled = false;
          this.plugin.report(error);
        },
      );
    });
    const download = actions.createEl("button", { text: t("source_download") });
    download.addEventListener("click", () => void this.plugin.downloadSource(this.source, text).catch((error: unknown) => this.plugin.report(error)));
    if (text.url) actions.createEl("a", { text: t("source_view_url"), href: text.url, attr: { target: "_blank", rel: "noopener" } });
    const content = text.content.trim();
    if (!content) {
      el.createDiv({ cls: "extendlm-muted", text: t("source_view_empty") });
      return;
    }
    const body = el.createDiv({ cls: "extendlm-source-text markdown-rendered" });
    await MarkdownRenderer.render(this.app, content.slice(0, VIEW_MAX_CHARS), body, "", this.rendering);
    if (content.length > VIEW_MAX_CHARS) el.createDiv({ cls: "extendlm-muted", text: t("source_view_cut") });
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.contentEl.empty();
    this.contentEl.createDiv({ cls: "extendlm-problem", text: describeError(error) });
    const help = errorHelp(error);
    if (help) this.contentEl.createDiv({ cls: "extendlm-muted", text: help });
  }
}
