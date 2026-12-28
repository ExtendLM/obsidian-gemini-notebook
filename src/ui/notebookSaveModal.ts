import { Modal, Notice, Setting, type App } from "obsidian";

import { t, type MessageKey } from "../i18n";
import type { SaveInclude } from "../notebookSave";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";

export interface NotebookSaveChoice {
  /** The folder that holds the notebook's folder; empty is the vault's top folder. */
  folder: string;
  include: SaveInclude;
}

const PARTS: readonly (keyof SaveInclude)[] = ["sources", "notes", "studio", "media", "chat"];

class NotebookSaveModal extends Modal {
  private folder: string;
  private readonly include: SaveInclude;
  private answered = false;

  constructor(
    app: App,
    private readonly notebook: string,
    choice: NotebookSaveChoice,
    private readonly done: (choice: NotebookSaveChoice | null) => void,
  ) {
    super(app);
    this.folder = choice.folder;
    this.include = { ...choice.include };
  }

  override onOpen(): void {
    this.setTitle(t("command_save_notebook"));
    this.contentEl.createEl("p", { text: t("notebook_save_desc", { notebook: this.notebook }) });
    new Setting(this.contentEl)
      .setName(t("generate_folder"))
      .setDesc(t("notebook_save_folder_desc") + " " + t("folder_hint"))
      .addText((text) => {
        text.setPlaceholder(t("folder_top")).setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, text.inputEl);
      });
    for (const part of PARTS) {
      new Setting(this.contentEl)
        .setName(t(("notebook_save_" + part) as MessageKey))
        .setDesc(t(("notebook_save_" + part + "_desc") as MessageKey))
        .addToggle((toggle) => toggle.setValue(this.include[part]).onChange((value) => (this.include[part] = value)));
    }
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
            if (!PARTS.some((part) => this.include[part])) {
              new Notice(t("notebook_save_nothing"));
              return;
            }
            this.answered = true;
            this.done({ folder: this.folder, include: { ...this.include } });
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

/** Asks where a notebook is saved and which of its parts; null when the user backs out. */
export const chooseNotebookSave = (app: App, notebook: string, choice: NotebookSaveChoice): Promise<NotebookSaveChoice | null> =>
  new Promise((resolve) => new NotebookSaveModal(app, notebook, choice, resolve).open());
