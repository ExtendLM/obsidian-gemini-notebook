import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";

interface PromptOptions {
  title: string;
  placeholder: string;
  confirmLabel: string;
}

class TextPromptModal extends Modal {
  private value = "";
  private answered = false;

  constructor(
    app: App,
    private readonly options: PromptOptions,
    private readonly done: (value: string | null) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.options.title);
    const submit = (): void => {
      const value = this.value.trim();
      if (!value) return;
      this.answered = true;
      this.done(value);
      this.close();
    };
    new Setting(this.contentEl).addText((text) => {
      text.setPlaceholder(this.options.placeholder).onChange((value) => (this.value = value));
      text.inputEl.addClass("extendlm-prompt-input");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) submit();
      });
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText(this.options.confirmLabel).setCta().onClick(submit))
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.done(null);
  }
}

/** Asks for one line of text; null when the user backs out. */
export const promptText = (app: App, options: PromptOptions): Promise<string | null> => new Promise((resolve) => new TextPromptModal(app, options, resolve).open());
