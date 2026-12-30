import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import { listed, orderIn, ordersFor, typeCounts, type ListView } from "../listView";
import type { NotebookSource } from "../mcp/api";
import { isSelectable } from "../sourceSelection";
import { renderTypeAndOrder } from "./listControls";
import { listedSource, sourceTypeLabel } from "./sourceTypes";

/**
 * Chooses which of the notebook's sources questions and Studio items use. The list can be filtered by title,
 * narrowed to one type of source and sorted, like the list of the Sources tab.
 */
class SourceSelectModal extends Modal {
  private readonly selected: Set<string>;

  constructor(
    app: App,
    private readonly notebook: string,
    private readonly sources: readonly NotebookSource[],
    isOn: (id: string) => boolean,
    /** The order the Sources tab is in; the dialog starts with it when it offers it. */
    private readonly order: string | undefined,
    private readonly finish: (chosen: Set<string> | null) => void,
  ) {
    super(app);
    this.selected = new Set(sources.filter((source) => isSelectable(source) && isOn(source.id)).map((source) => source.id));
  }

  override onOpen(): void {
    this.setTitle(t("sources_select_title"));
    this.modalEl.addClass("extendlm-source-select", "extendlm-list-modal");
    const el = this.contentEl;
    el.createEl("p", { text: t("sources_select_desc", { notebook: this.notebook }) });
    if (this.sources.length === 0) {
      el.createDiv({ cls: "extendlm-muted", text: t("sources_empty") });
      return;
    }
    const usable = this.sources.filter(isSelectable);
    const filter = el.createEl("input", { type: "search", cls: "extendlm-prompt-input", placeholder: t("notes_filter") });
    const types = typeCounts(this.sources, listedSource);
    const orders = ordersFor(this.sources.map(listedSource));
    const view: ListView = { query: "", type: "", order: orderIn(this.order, orders) };
    const viewRow = el.createDiv({ cls: "extendlm-list-row extendlm-import-view" });
    const controls = new Setting(el);
    const list = el.createDiv({ cls: "extendlm-note-list" });
    const footer = new Setting(el);
    const update = (): void => {
      footer.setName(t("sources_select_count", { on: this.selected.size, count: usable.length }));
    };
    const visible = (): NotebookSource[] => listed(this.sources, listedSource, { ...view, query: filter.value });
    const render = (): void => {
      list.empty();
      for (const source of visible()) {
        const row = list.createEl("label", { cls: "extendlm-import-row" });
        const box = row.createEl("input", { type: "checkbox" });
        // A source that failed or is still being processed cannot be used: its box is locked and empty.
        box.checked = this.selected.has(source.id);
        box.disabled = !isSelectable(source);
        box.addEventListener("change", () => {
          if (box.checked) this.selected.add(source.id);
          else this.selected.delete(source.id);
          update();
        });
        row.createSpan({ cls: "extendlm-source-title", text: source.title || t("notebook_untitled") });
        if (source.failed) row.createSpan({ cls: "extendlm-badge is-failed", text: t("sources_failed"), attr: { "aria-label": t("sources_failed_hint") } });
        else if (!source.ready) row.createSpan({ cls: "extendlm-badge", text: t("sources_processing") });
      }
      update();
    };
    controls
      .addButton((button) =>
        button.setButtonText(t("sources_select_visible")).onClick(() => {
          for (const source of visible()) if (isSelectable(source)) this.selected.add(source.id);
          render();
        }),
      )
      .addButton((button) =>
        button.setButtonText(t("notes_clear")).onClick(() => {
          this.selected.clear();
          render();
        }),
      );
    filter.addEventListener("input", render);
    renderTypeAndOrder(viewRow, { view, total: this.sources.length, types, typeLabel: sourceTypeLabel, typeTip: t("sources_filter_tip"), orders, changed: render });
    render();
    footer
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText(t("common_save"))
          .setCta()
          .onClick(() => {
            // With nothing ticked there is nothing a question or a Studio item could use.
            if (this.selected.size === 0) return void new Notice(t("sources_import_choose"));
            this.finish(new Set(this.selected));
            this.close();
          }),
      );
  }

  override onClose(): void {
    this.contentEl.empty();
    this.finish(null);
  }
}

/** The ids that were ticked, or null when the dialog was closed without saving. */
export const pickSources = (app: App, notebook: string, sources: readonly NotebookSource[], isOn: (id: string) => boolean, order?: string): Promise<Set<string> | null> =>
  new Promise((resolve) => new SourceSelectModal(app, notebook, sources, isOn, order, resolve).open());
