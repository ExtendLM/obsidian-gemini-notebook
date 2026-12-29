import { Modal, Setting, type App, type ButtonComponent, type TextComponent } from "obsidian";

import { t } from "../i18n";
import { describeError, errorHelp } from "../messages";

interface PromptOptions {
  title: string;
  placeholder: string;
  confirmLabel: string;
  /**
   * What the text is for. The dialog stays open while this runs, with a spinner and `busyLabel`, and closes
   * when it is done. When it fails the dialog says why and can be tried again.
   */
  work?: (value: string) => Promise<void>;
  busyLabel?: string;
}

class TextPromptModal extends Modal {
  private value = "";
  private answered = false;
  private busy = false;

  constructor(
    app: App,
    private readonly options: PromptOptions,
    private readonly done: (value: string | null) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.options.title);
    let input: TextComponent | null = null;
    let confirm: ButtonComponent | null = null;
    let cancel: ButtonComponent | null = null;
    const submit = (): void => {
      const value = this.value.trim();
      if (!value || this.busy) return;
      const work = this.options.work;
      if (!work) {
        this.answered = true;
        this.done(value);
        this.close();
        return;
      }
      this.busy = true;
      input?.setDisabled(true);
      confirm?.setDisabled(true);
      cancel?.setDisabled(true);
      status.empty();
      status.removeClass("is-hidden");
      const waiting = status.createDiv({ cls: "extendlm-thinking" });
      waiting.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
      waiting.createSpan({ cls: "extendlm-muted", text: this.options.busyLabel ?? "" });
      void work(value).then(
        () => {
          this.busy = false;
          this.answered = true;
          this.done(value);
          this.close();
        },
        (error: unknown) => {
          this.busy = false;
          input?.setDisabled(false);
          confirm?.setDisabled(false);
          cancel?.setDisabled(false);
          status.empty();
          status.createDiv({ cls: "extendlm-problem", text: describeError(error) });
          const help = errorHelp(error);
          if (help) status.createDiv({ cls: "extendlm-muted", text: help });
        },
      );
    };
    new Setting(this.contentEl).addText((text) => {
      input = text;
      text.setPlaceholder(this.options.placeholder).onChange((value) => (this.value = value));
      text.inputEl.addClass("extendlm-prompt-input");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) submit();
      });
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    const status = this.contentEl.createDiv({ cls: "extendlm-prompt-status is-hidden" });
    new Setting(this.contentEl)
      .addButton((button) => {
        confirm = button;
        button.setButtonText(this.options.confirmLabel).setCta().onClick(submit);
      })
      .addButton((button) => {
        cancel = button;
        button.setButtonText(t("common_cancel")).onClick(() => this.close());
      });
  }

  /** While the work runs the dialog stays: closing it would leave the work without its result. */
  override close(): void {
    if (this.busy) return;
    super.close();
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.done(null);
  }
}

/** Asks for one line of text; null when the user backs out. */
export const promptText = (app: App, options: PromptOptions): Promise<string | null> => new Promise((resolve) => new TextPromptModal(app, options, resolve).open());
