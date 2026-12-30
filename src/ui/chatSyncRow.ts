// How the chat is kept in sync: the row of the dialog that asks where the entire chat is saved, with the switch
// for auto sync and "Sync now".

import { Setting } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";

/** "Sync now": the button turns and waits while the chat is brought up to date. */
const addSyncNow = (setting: Setting, plugin: ExtendLMPlugin, done?: () => void): HTMLButtonElement => {
  const made: { el?: HTMLButtonElement } = {};
  setting.addButton((button) => {
    made.el = button.buttonEl;
    button.setButtonText(t("chat_sync_now")).onClick(async () => {
      button.setDisabled(true);
      const spinner = createSpan({ cls: "extendlm-spinner extendlm-button-spinner", attr: { "aria-hidden": "true" } });
      button.buttonEl.prepend(spinner);
      try {
        await plugin.syncChat(true);
      } finally {
        spinner.remove();
        button.setDisabled(false);
        done?.();
      }
    });
  });
  return made.el ?? setting.controlEl.createEl("button");
};

interface ChatSyncRow {
  /** In the dialog that saves a chat: the row also says that saving moves auto sync to the new note. */
  saving: boolean;
  /** After "Sync now", which can find that the note is gone. */
  done?: () => void;
}

/**
 * The switch for auto sync, with what it does and that only the chat note saved last is kept in sync: in the
 * dialog that asks where the entire chat is saved, and in the dialog of the sync icon. The switch counts at
 * once, also when the dialog is cancelled afterwards: switched off, the note that was in sync is no longer
 * brought up to date, and the row says so. Switched on, it names the note that is in sync and has "Sync now".
 */
export const renderChatSyncRow = (container: HTMLElement, plugin: ExtendLMPlugin, options: ChatSyncRow): void => {
  const row = new Setting(container).setName(t("chat_sync_name"));
  row.settingEl.addClass("extendlm-chat-sync");
  const note = plugin.settings.chatNote;
  // "Sync now" is for the note that is in sync.
  const syncNow = note ? addSyncNow(row, plugin, options.done) : null;
  const show = (on: boolean): void => {
    const inSync = note ? t(options.saving ? "chat_sync_current" : "chat_sync_note", { path: note.path }) : t("chat_sync_none");
    const state = on ? inSync : note ? t("chat_sync_stopped", { path: note.path }) : "";
    row.setDesc(t("chat_sync_dialog_desc") + (state ? " " + state : ""));
    syncNow?.toggle(on);
  };
  show(plugin.settings.chatSync);
  row.addToggle((toggle) =>
    toggle.setValue(plugin.settings.chatSync).onChange(async (value) => {
      plugin.settings.chatSync = value;
      show(value);
      plugin.chatSyncChanged();
      await plugin.saveSettings();
    }),
  );
};
