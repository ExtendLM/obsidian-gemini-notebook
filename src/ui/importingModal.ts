// What is being sent to a notebook right now: the files of "Add files", or a folder that is imported or kept
// in sync. It follows the sending while it is open, and "Stop" ends it.

import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";

class ImportingModal extends Modal {
  private off: (() => void) | null = null;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("importing_title"));
    this.modalEl.addClass("extendlm-importing-modal");
    this.off = this.plugin.onImportsChanged(() => this.render());
    this.render();
  }

  override onClose(): void {
    this.off?.();
    this.off = null;
    this.contentEl.empty();
  }

  private render(): void {
    const el = this.contentEl;
    el.empty();
    const runs = this.plugin.importsNow();
    if (runs.length === 0) el.createDiv({ cls: "extendlm-importing-none extendlm-muted", text: t("importing_none") });
    for (const run of runs) {
      const block = el.createDiv({ cls: "extendlm-importing-run" });
      block.createDiv({ text: run.folder ? t("importing_folder", { folder: run.folder, notebook: run.notebook }) : t("importing_files", { notebook: run.notebook }) });
      const now = block.createDiv({ cls: "extendlm-importing-now" });
      now.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
      const text = run.stopping ? t("importing_stopping") : run.index === 0 ? t("importing_starting") : t("send_progress", { index: run.index, total: run.total, title: run.title });
      now.createSpan({ text });
    }
    const buttons = new Setting(el);
    if (runs.length > 0) {
      buttons.addButton((button) =>
        button
          .setButtonText(t("importing_stop"))
          .setDisabled(runs.every((run) => run.stopping))
          .onClick(() => this.plugin.stopImports()),
      );
    }
    buttons.addButton((button) => button.setButtonText(t("common_close")).onClick(() => this.close()));
  }
}

/** Shows what is being sent to a notebook right now, with "Stop". */
export const showImportingDialog = (app: App, plugin: ExtendLMPlugin): void => {
  new ImportingModal(app, plugin).open();
};
