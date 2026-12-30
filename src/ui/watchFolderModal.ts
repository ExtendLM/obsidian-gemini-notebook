// Importing a folder into a notebook, and the folders that are kept in sync. "Import folder" sends the files
// of a folder as sources, once, or with auto sync: then a file that is added to the folder later follows by
// itself. "Synced folders" lists the folders with auto sync, says what waits in each, and removes one.

import { Modal, Setting, type App } from "obsidian";

import { t, tCount } from "../i18n";
import type ExtendLMPlugin from "../main";
import { notebookLabel } from "../settings";
import { ExistingFolderSuggest, vaultFolders } from "./fileSuggest";

type WatchState = ReturnType<ExtendLMPlugin["watchStates"]>[number];

/** "Import folder": which folder, what of it goes now, how much room the notebook has, and auto sync. */
class ImportFolderModal extends Modal {
  private folder: string;
  /** Auto sync is off until it is switched on. */
  private autoSync = false;
  private suggest: ExistingFolderSuggest | null = null;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(app);
    // The folder of the open note, when there is one: a folder that does not exist would only be in the way.
    const start = plugin.startFolder();
    this.folder = start && app.vault.getFolderByPath(start) ? start : "";
  }

  override onOpen(): void {
    this.setTitle(t("import_folder"));
    this.modalEl.addClass("extendlm-import-folder-modal");
    const el = this.contentEl;
    const plugin = this.plugin;
    const saved = plugin.settings.notebook;
    const notebook = saved ? notebookLabel(saved, t("notebook_untitled")) : t("notebook_untitled");
    el.createEl("p", { text: t("import_folder_desc", { notebook }) });
    let room: { count: number; limit?: number } | null = null;
    // The folder is picked from the vault's folders: the field lists them all when it is clicked, and narrows
    // the list as one types. The vault's top folder is not one of them: it is not imported.
    const none = vaultFolders(this.app).length === 0;
    new Setting(el)
      .setName(t("import_folder_folder"))
      .setDesc(t("watch_folder_desc"))
      .addSearch((search) => {
        search.inputEl.addClass("extendlm-folder-search");
        search
          .setPlaceholder(t(none ? "import_folder_no_folders" : "import_folder_choose"))
          .setValue(this.folder)
          .setDisabled(none)
          .onChange((value) => {
            this.folder = value.trim().replace(/^\/+|\/+$/g, "");
            update();
          });
        this.suggest = new ExistingFolderSuggest(this.app, search.inputEl);
      });
    const info = el.createDiv({ cls: "extendlm-watch-info" });
    const sync = new Setting(el).setName(t("chat_sync_name"));
    sync.settingEl.addClass("extendlm-folder-sync");
    const update = (): void => {
      info.empty();
      const fresh = plugin.newInFolder(this.folder);
      info.createDiv({ text: fresh === null ? t("watch_pick_folder") : fresh === 0 ? t("watch_now_none") : tCount("watch_now", fresh) });
      if (room && room.limit !== undefined) {
        const left = Math.max(0, room.limit - room.count);
        info.createDiv({ cls: "extendlm-muted", text: t("watch_room", { notebook, count: room.count, limit: room.limit }) + (fresh !== null && fresh > left ? " " + tCount("watch_room_short", left) : "") });
      }
      // A folder that is kept in sync already says so.
      sync.setDesc(t("import_folder_sync_desc") + (plugin.isSyncedFolder(this.folder) ? " " + t("import_folder_synced", { notebook }) : ""));
    };
    sync.addToggle((toggle) => toggle.setValue(this.autoSync).onChange((value) => (this.autoSync = value)));
    update();
    // How full the notebook is takes a request: the line appears when it is known.
    void plugin
      .sourceRoom()
      .then((read) => {
        room = read;
        if (info.isConnected) update();
      })
      .catch(() => undefined);
    new Setting(el)
      .addButton((button) =>
        button
          .setButtonText(t("notes_import_button"))
          .setCta()
          // The button has the focus at first: the list of folders opens when the field is clicked, not by itself.
          .then((item) => window.setTimeout(() => item.buttonEl.focus(), 0))
          .onClick(async () => {
            if (await plugin.importFolder(this.folder, this.autoSync)) this.close();
          }),
      )
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
  }

  override onClose(): void {
    this.suggest?.close();
    this.contentEl.empty();
  }
}

/** "Synced folders": the folders with auto sync, each with where it goes, what waits, and "Remove". */
class SyncedFoldersModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("watch_title"));
    this.modalEl.addClass("extendlm-watch-modal");
    this.draw();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  /** What a synced folder holds that is not sent yet, in a line. */
  private stateLine(state: WatchState): string {
    const lines: string[] = [];
    if (state.watch.full && state.due > 0) lines.push(t("watch_state_full"));
    else if (state.due > 0) lines.push(tCount("watch_state_due", state.due));
    if (state.waiting > 0) lines.push(tCount("watch_state_waiting", state.waiting));
    if (state.failed > 0) lines.push(tCount("watch_state_failed", state.failed));
    return lines.join(" ") || t("watch_state_idle");
  }

  private draw(): void {
    const el = this.contentEl;
    const plugin = this.plugin;
    el.empty();
    el.createEl("p", { text: t("watch_desc") });
    const states = plugin.watchStates();
    if (states.length === 0) el.createDiv({ cls: "extendlm-muted", text: t("watch_none") });
    const list = el.createDiv({ cls: "extendlm-watch-list" });
    for (const state of states) {
      const { watch } = state;
      new Setting(list)
        .setName(watch.folder)
        .setDesc(t("watch_for", { notebook: watch.notebookTitle || t("notebook_untitled") }) + " " + this.stateLine(state))
        .addButton((button) =>
          button
            .setButtonText(t("watch_remove"))
            .setTooltip(t("watch_remove_tip"))
            .onClick(async () => {
              await plugin.stopWatching(watch);
              this.draw();
            }),
        );
    }
    const footer = new Setting(el);
    if (states.length > 0) {
      footer.setName(tCount("watch_count", states.length)).addButton((button) =>
        button.setButtonText(t("chat_sync_now")).onClick(async () => {
          button.setDisabled(true);
          const spinner = createSpan({ cls: "extendlm-spinner extendlm-button-spinner", attr: { "aria-hidden": "true" } });
          button.buttonEl.prepend(spinner);
          try {
            await plugin.syncWatchedFolders(true);
          } finally {
            // The list shows what is left to send after the run.
            if (el.isConnected) this.draw();
          }
        }),
      );
    }
    footer.addButton((button) => button.setButtonText(t("common_close")).onClick(() => this.close()));
  }
}

export const showImportFolderDialog = (app: App, plugin: ExtendLMPlugin): void => new ImportFolderModal(app, plugin).open();

export const showSyncedFoldersDialog = (app: App, plugin: ExtendLMPlugin): void => new SyncedFoldersModal(app, plugin).open();
