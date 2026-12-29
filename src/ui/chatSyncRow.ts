// How the chat is kept in sync, with "Sync now": a row in the dialog that asks where a chat is saved, and a
// button for the settings tab.

import { Setting } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";

/** "Sync now": the button turns and waits while the chat is brought up to date. */
export const addSyncNow = (setting: Setting, plugin: ExtendLMPlugin, done?: () => void): void => {
  setting.addButton((button) => {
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
};

/**
 * In the dialog that asks where the entire chat is saved: a switch for auto sync, with what it does and that
 * only the chat note saved last is kept in sync. Switched on, it also says which note that is now. The switch
 * starts as auto sync is set, and `changed` hears the choice; it counts when the chat is saved.
 */
export const renderChatSyncRow = (container: HTMLElement, plugin: ExtendLMPlugin, on: boolean, changed: (on: boolean) => void): void => {
  const row = new Setting(container).setName(t("chat_sync_name"));
  row.settingEl.addClass("extendlm-chat-sync");
  const note = plugin.settings.chatNote;
  const describe = (value: boolean): void => {
    row.setDesc(t("chat_sync_dialog_desc") + (value ? " " + (note ? t("chat_sync_current", { path: note.path }) : t("chat_sync_none")) : ""));
  };
  describe(on);
  // "Sync now" is for the note that is in sync already.
  if (plugin.settings.chatSync && note) addSyncNow(row, plugin);
  row.addToggle((toggle) =>
    toggle.setValue(on).onChange((value) => {
      changed(value);
      describe(value);
    }),
  );
};
