import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";

/** What an answer cited: the text, and where the source is in this vault when it came from it. */
export interface CitedPassage {
  title: string;
  text: string;
  vaultPath?: string;
}

/**
 * Shows the text a citation stands for, with a button that copies it. Only that text: the source is not
 * read, and no note or file is opened. For a source that came from this vault it says where the file is.
 */
export class CitationModal extends Modal {
  constructor(
    app: App,
    private readonly cited: CitedPassage,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.cited.title);
    this.modalEl.addClass("extendlm-citation-modal");
    const el = this.contentEl;
    el.createDiv({ cls: "extendlm-section-label", text: t("source_cited_passage") });
    // The passage as one text: its paragraphs follow each other without the source's blank lines.
    const text = this.cited.text.trim().replace(/[ \t]*\n\s*/g, "\n");
    if (text) el.createEl("blockquote", { cls: "extendlm-cited-quote", text });
    if (this.cited.vaultPath) el.createDiv({ cls: "extendlm-muted extendlm-cited-vault", text: t("source_cited_in_vault", { path: this.cited.vaultPath }) });
    const buttons = new Setting(el);
    if (text) {
      buttons.addButton((button) =>
        button
          .setButtonText(t("common_copy"))
          .setCta()
          .onClick(() => void navigator.clipboard.writeText(text).then(() => new Notice(t("common_copied")))),
      );
    }
    buttons.addButton((button) => button.setButtonText(t("common_close")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
