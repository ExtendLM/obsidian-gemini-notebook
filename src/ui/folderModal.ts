import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";

export interface FolderChoice {
  /** Empty is the vault's top folder. */
  folder: string;
  /** Save later ones there without asking. */
  remember: boolean;
  /** Stop saving to the current folder, ignoring edits to the field. */
  stop?: boolean;
}

interface FolderPrompt {
  title: string;
  /** A line above the field, such as what is in the vault already. */
  note?: string;
  /** The folder the field starts with. */
  folder: string;
  folderDesc: string;
  saveLabel?: string;
  stopLabel?: string;
  /** What remembering the folder does; without it the dialog has no such switch (a one-off choice). */
  rememberDesc?: string;
  /** The folder the field starts with is a remembered one: the switch starts on. */
  remembered?: boolean;
  /** Rows of the caller's own, above the buttons. */
  more?: (container: HTMLElement) => void;
}

class FolderModal extends Modal {
  private folder: string;
  private remember = false;
  private answered = false;

  constructor(
    app: App,
    private readonly prompt: FolderPrompt,
    private readonly done: (choice: FolderChoice | null) => void,
  ) {
    super(app);
    this.folder = prompt.folder;
    this.remember = prompt.remembered === true;
  }

  override onOpen(): void {
    this.setTitle(this.prompt.title);
    if (this.prompt.note) this.contentEl.createEl("p", { cls: "extendlm-folder-note", text: this.prompt.note });
    new Setting(this.contentEl)
      .setName(t("generate_folder"))
      .setDesc(this.prompt.folderDesc + " " + t("folder_hint"))
      .addText((text) => {
        text.setPlaceholder(t("folder_top")).setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, text.inputEl);
      });
    const rememberDesc = this.prompt.rememberDesc;
    if (rememberDesc !== undefined) {
      new Setting(this.contentEl)
        .setName(t("common_remember_folder"))
        .setDesc(rememberDesc)
        .addToggle((toggle) => toggle.setValue(this.remember).onChange((value) => (this.remember = value)));
    }
    this.prompt.more?.(this.contentEl);
    const buttons = new Setting(this.contentEl)
      .addButton((button) =>
        button
          .setButtonText(this.prompt.saveLabel ?? t("common_save"))
          .setCta()
          .then((save) => window.setTimeout(() => save.buttonEl.focus(), 0))
          .onClick(() => {
            if (!validFolder(this.folder)) {
              new Notice(t("notes_bad_folder"));
              return;
            }
            this.answered = true;
            this.done({ folder: this.folder, remember: this.remember });
            this.close();
          }),
      );
    const stop = this.prompt.stopLabel;
    if (stop) {
      buttons.addButton((button) => button.setButtonText(stop).onClick(() => {
        this.answered = true;
        this.done({ folder: this.prompt.folder, remember: false, stop: true });
        this.close();
      }));
    }
    buttons.addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.done(null);
  }
}

/** Asks which vault folder something is saved to; null when the user backs out. */
export const chooseFolder = (app: App, prompt: FolderPrompt): Promise<FolderChoice | null> =>
  new Promise((resolve) => new FolderModal(app, prompt, resolve).open());
