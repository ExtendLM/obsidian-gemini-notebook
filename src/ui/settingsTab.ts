// The settings tab. Obsidian 1.13 and later read the rows from getSettingDefinitions(), which also makes
// them searchable in settings; older versions call display(). Both draw the same rows.

import { PluginSettingTab, requireApiVersion, Setting, type App, type SettingDefinitionItem } from "obsidian";

import { EXTENSION_URL, SETUP_GUIDE_URL } from "../config";
import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import { describeError } from "../messages";
import { notebookLabel } from "../settings";
import { folderSetting } from "../savedFolder";
import { addSyncNow } from "./chatSyncRow";
import { FolderSuggest } from "./fileSuggest";

interface Row {
  name: string;
  /** Read each time the row is drawn, so it follows the plugin's state. */
  desc: () => string;
  /** Adds the row's buttons or toggle, also each time the row is drawn. */
  build?: (setting: Setting) => void;
}

export class SettingsTab extends PluginSettingTab {
  /** The answer of the last connection check, shown until the tab is drawn anew for another reason. */
  private connectionResult: string | null = null;

  constructor(
    app: App,
    private readonly extendlm: ExtendLMPlugin,
  ) {
    super(app, extendlm);
  }

  // Obsidian keeps these definitions from the moment the tab is registered, so what changes later (signed in
  // or not, the chosen notebook) is read inside render, which runs each time the tab is shown.
  override getSettingDefinitions(): SettingDefinitionItem[] {
    return this.rows().map((row) => {
      const build = row.build;
      return build ? { name: row.name, desc: row.desc(), render: (setting: Setting) => build(setting.setName(row.name).setDesc(row.desc())) } : { name: row.name, desc: row.desc() };
    });
  }

  /** Obsidian before 1.13. */
  override display(): void {
    this.containerEl.empty();
    for (const row of this.rows()) {
      const setting = new Setting(this.containerEl).setName(row.name).setDesc(row.desc());
      row.build?.(setting);
    }
  }

  private redraw(): void {
    if (requireApiVersion("1.13.0")) this.update();
    else this.display();
  }

  private rows(): Row[] {
    const plugin = this.extendlm;
    return [
      {
        name: t("settings_requirements_name"),
        desc: () => t("settings_requirements_desc"),
        build: (setting) =>
          setting
            .addButton((button) => button.setButtonText(t("settings_get_extension")).onClick(() => window.open(EXTENSION_URL)))
            .addButton((button) => button.setButtonText(t("settings_setup_guide")).onClick(() => window.open(SETUP_GUIDE_URL))),
      },
      {
        name: t("settings_account_name"),
        desc: () => t(plugin.session.isSignedIn() ? "settings_account_signed_in" : "settings_account_signed_out"),
        build: (setting) =>
          setting.addButton((button) => {
            const signedIn = plugin.session.isSignedIn();
            button.setButtonText(t(signedIn ? "command_sign_out" : "command_sign_in")).onClick(async () => {
              if (signedIn) await plugin.signOut();
              else await plugin.signIn();
              this.connectionResult = null;
              this.redraw();
            });
            if (!signedIn) button.setCta();
          }),
      },
      {
        name: t("settings_connection_name"),
        desc: () => this.connectionResult ?? t("settings_connection_desc"),
        build: (setting) =>
          setting.addButton((button) =>
            button.setButtonText(t("settings_connection_check")).onClick(async () => {
              button.setDisabled(true);
              try {
                this.connectionResult = await plugin.checkConnection();
              } catch (error) {
                this.connectionResult = describeError(error);
              }
              this.redraw();
            }),
          ),
      },
      {
        name: t("settings_notebook_name"),
        desc: () => {
          const notebook = plugin.settings.notebook;
          return notebook ? notebookLabel(notebook, t("notebook_untitled")) : t("settings_notebook_none");
        },
        build: (setting) =>
          setting.addButton((button) =>
            button.setButtonText(t("settings_notebook_choose")).onClick(async () => {
              try {
                await plugin.chooseNotebook();
              } catch (error) {
                plugin.report(error);
              }
              this.redraw();
            }),
          ),
      },
      {
        name: t("settings_include_note_name"),
        desc: () => t("settings_include_note_desc"),
        build: (setting) =>
          setting.addToggle((toggle) =>
            toggle.setValue(plugin.settings.includeActiveNote).onChange(async (value) => {
              plugin.settings.includeActiveNote = value;
              await plugin.saveSettings();
              plugin.refreshViews();
            }),
          ),
      },
      {
        name: t("settings_keep_chat_name"),
        desc: () => t("settings_keep_chat_desc"),
        build: (setting) =>
          setting.addToggle((toggle) =>
            toggle.setValue(plugin.settings.keepChat).onChange(async (value) => {
              plugin.settings.keepChat = value;
              // Switched off means nothing stays on disk.
              if (!value) plugin.settings.chats = {};
              await plugin.saveSettings();
            }),
          ),
      },
      {
        name: t("settings_studio_folder_name"),
        desc: () => t("settings_studio_folder_desc"),
        build: (setting) =>
          setting.addText((text) => {
            text.setValue(plugin.settings.studioFolder).onChange(async (value) => {
              plugin.settings.studioFolder = folderSetting(value, true);
              await plugin.saveSettings();
            });
            new FolderSuggest(this.app, text.inputEl);
          }),
      },
      {
        name: t("settings_chat_folder_name"),
        desc: () => t("settings_chat_folder_desc"),
        build: (setting) =>
          setting.addText((text) => {
            text.setValue(plugin.settings.chatFolder).onChange(async (value) => {
              plugin.settings.chatFolder = folderSetting(value, true);
              await plugin.saveSettings();
            });
            new FolderSuggest(this.app, text.inputEl);
          }),
      },
      {
        name: t("settings_chat_sync_name"),
        desc: () => t("settings_chat_sync_desc") + " " + (plugin.settings.chatNote ? t("chat_sync_note", { path: plugin.settings.chatNote.path }) : t("chat_sync_none")),
        build: (setting) => {
          if (plugin.settings.chatSync) addSyncNow(setting, plugin, () => this.redraw());
          setting.addToggle((toggle) =>
            toggle.setValue(plugin.settings.chatSync).onChange(async (value) => {
              plugin.settings.chatSync = value;
              await plugin.saveSettings();
              this.redraw();
            }),
          );
        },
      },
      {
        name: t("settings_source_folder_name"),
        desc: () => t("settings_source_folder_desc"),
        build: (setting) =>
          setting.addText((text) => {
            text.setValue(plugin.settings.sourceFolder).onChange(async (value) => {
              plugin.settings.sourceFolder = folderSetting(value, true);
              await plugin.saveSettings();
            });
            new FolderSuggest(this.app, text.inputEl);
          }),
      },
      {
        name: t("settings_notebook_folder_name"),
        desc: () => t("settings_notebook_folder_desc"),
        build: (setting) =>
          setting.addText((text) => {
            text.setValue(plugin.settings.notebookFolder).onChange(async (value) => {
              plugin.settings.notebookFolder = value.trim().replace(/^\/+|\/+$/g, "");
              await plugin.saveSettings();
            });
            new FolderSuggest(this.app, text.inputEl);
          }),
      },
      {
        name: t("settings_skip_exported_name"),
        desc: () => t("settings_skip_exported_desc"),
        build: (setting) =>
          setting.addToggle((toggle) =>
            toggle.setValue(plugin.settings.skipExported).onChange(async (value) => {
              plugin.settings.skipExported = value;
              await plugin.saveSettings();
            }),
          ),
      },
      { name: t("settings_privacy_name"), desc: () => t("settings_privacy_desc") },
    ];
  }
}
