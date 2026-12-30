// The chat note that is kept in sync: where it is, the switch for auto sync, "Sync now" and a way to open it.

import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import { renderChatSyncRow } from "./chatSyncRow";

class ChatSyncModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("chat_sync_title"));
    this.modalEl.addClass("extendlm-chat-sync-modal");
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const el = this.contentEl;
    el.empty();
    // "Sync now" can find that the note is gone: the dialog then shows what is left.
    renderChatSyncRow(el, this.plugin, { saving: false, done: () => this.render() });
    const note = this.plugin.settings.chatNote;
    const file = note ? this.app.vault.getFileByPath(note.path) : null;
    const buttons = new Setting(el);
    if (file) {
      buttons.addButton((button) =>
        button.setButtonText(t("chat_sync_open")).onClick(() => {
          this.close();
          void this.app.workspace.getLeaf("tab").openFile(file);
        }),
      );
    }
    buttons.addButton((button) => button.setButtonText(t("common_close")).onClick(() => this.close()));
  }
}

/** Shows which chat note is kept in sync, with the switch that turns auto sync on and off. */
export const showChatSync = (app: App, plugin: ExtendLMPlugin): void => {
  new ChatSyncModal(app, plugin).open();
};
