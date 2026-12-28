import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";

export interface ChatFolderChoice {
  /** Empty is the vault's top folder. */
  folder: string;
  /** Save later chats there without asking. */
  remember: boolean;
}

class SaveChatModal extends Modal {
  private remember = false;
  private answered = false;

  constructor(
    app: App,
    private folder: string,
    private readonly done: (choice: ChatFolderChoice | null) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("command_save_chat"));
    new Setting(this.contentEl)
      .setName(t("generate_folder"))
      .setDesc(t("chat_save_folder_desc"))
      .addText((text) => {
        text.setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, text.inputEl);
      });
    new Setting(this.contentEl)
      .setName(t("chat_save_remember"))
      .setDesc(t("chat_save_remember_desc"))
      .addToggle((toggle) => toggle.setValue(this.remember).onChange((value) => (this.remember = value)));
    new Setting(this.contentEl)
      .addButton((button) =>
        button
          .setButtonText(t("chat_save_button"))
          .setCta()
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

/** Asks where a chat is saved, starting from `folder`; null when the user backs out. */
export const chooseChatFolder = (app: App, folder: string): Promise<ChatFolderChoice | null> =>
  new Promise((resolve) => new SaveChatModal(app, folder, resolve).open());
