import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";

interface ConfirmOptions {
  title: string;
  text: string;
  items?: string[];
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
    if (this.options.items?.length) {
      const list = this.contentEl.createEl("ul", { cls: "extendlm-replacements" });
      for (const title of this.options.items) list.createEl("li", { text: title });
    }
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

class MessageModal extends Modal {
  constructor(
    app: App,
    private readonly options: { title: string; text: string },
    private readonly done: () => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.options.title);
    this.modalEl.addClass("extendlm-message");
    this.contentEl.createEl("p", { text: this.options.text });
    new Setting(this.contentEl).addButton((button) => {
      button
        .setButtonText(t("common_ok"))
        .setCta()
        .onClick(() => this.close());
      window.setTimeout(() => button.buttonEl.focus(), 0);
    });
  }

  override onClose(): void {
    this.contentEl.empty();
    this.done();
  }
}

/** Says something that happened, in a dialog with one button; resolves when it is closed. */
export const showMessage = (app: App, options: { title: string; text: string }): Promise<void> => new Promise((resolve) => new MessageModal(app, options, resolve).open());
