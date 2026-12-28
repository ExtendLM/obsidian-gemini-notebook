import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";

export interface FolderChoice {
  /** Empty is the vault's top folder. */
  folder: string;
  /** Save later ones there without asking. */
  remember: boolean;
}

interface FolderPrompt {
  title: string;
  /** The folder the field starts with. */
  folder: string;
  folderDesc: string;
  rememberDesc: string;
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
  }

  override onOpen(): void {
    this.setTitle(this.prompt.title);
    new Setting(this.contentEl)
      .setName(t("generate_folder"))
      .setDesc(this.prompt.folderDesc)
      .addText((text) => {
        text.setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, text.inputEl);
      });
    new Setting(this.contentEl)
      .setName(t("common_remember_folder"))
      .setDesc(this.prompt.rememberDesc)
      .addToggle((toggle) => toggle.setValue(this.remember).onChange((value) => (this.remember = value)));
    new Setting(this.contentEl)
      .addButton((button) =>
        button
          .setButtonText(t("common_save"))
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
      )
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.contentEl.empty();
    if (!this.answered) this.done(null);
  }
}

/** Asks which vault folder something is saved to; null when the user backs out. */
export const chooseFolder = (app: App, prompt: FolderPrompt): Promise<FolderChoice | null> =>
  new Promise((resolve) => new FolderModal(app, prompt, resolve).open());
