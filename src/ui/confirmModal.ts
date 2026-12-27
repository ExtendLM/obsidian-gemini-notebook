import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";

interface ConfirmOptions {
  title: string;
  text: string;
  detail?: string;
  confirmLabel: string;
}

class ConfirmModal extends Modal {
  private answered = false;

  constructor(
    app: App,
    private readonly options: ConfirmOptions,
    private readonly done: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.options.title);
    this.contentEl.createEl("p", { text: this.options.text });
    if (this.options.detail) this.contentEl.createEl("p", { text: this.options.detail, cls: "extendlm-muted" });
    new Setting(this.contentEl)
      .addButton((button) =>
        button
          .setButtonText(this.options.confirmLabel)
          .setCta()
          .onClick(() => {
            this.answered = true;
            this.done(true);
            this.close();
          }),
      )
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.done(false);
  }
}

export const confirm = (app: App, options: ConfirmOptions): Promise<boolean> => new Promise((resolve) => new ConfirmModal(app, options, resolve).open());
