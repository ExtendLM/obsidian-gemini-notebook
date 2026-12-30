// The sidebar's Sources tab: what is in the notebook, with a switch per source. Sources that are switched off
// are left out of questions and Studio items. The list can be searched, narrowed to one type of source and
// sorted. It is read when the tab is first shown.

import { setIcon } from "obsidian";

import { t, tCount } from "../i18n";
import type ExtendLMPlugin from "../main";
import { listed, orderIn, ordersFor, typeCounts, type ListView } from "../listView";
import type { NotebookSource } from "../mcp/api";
import { describeError, errorHelp } from "../messages";
import { keepTyping, renderListLoading, renderSearch, renderTypeAndOrder } from "./listControls";
import { SourceModal } from "./sourceModal";
import { listedSource, sourceTypeLabel } from "./sourceTypes";

export class SourcesPanel {
  private active = false;
  private sources: NotebookSource[] | null = null;
  /** The notebook's sources changed while the tab was not shown: read them again when it is. */
  private stale = false;
  private loading = false;
  private problem: unknown = null;
  private notebookId: string | undefined;
  /** What the list shows of the sources: the searched words, the one type, the order. */
  private readonly view: ListView = { query: "", type: "", order: "original" };
  private searchEl: HTMLInputElement | null = null;
  private bodyEl: HTMLElement | null = null;
  /** "Importing…", above the search field while files are sent to a notebook. */
  private importingEl: HTMLElement | null = null;
  /** The sources that are being saved into the vault from their row: the save icon of each turns. */
  private readonly saving = new Set<string>();

  constructor(
    private readonly el: HTMLElement,
    private readonly plugin: ExtendLMPlugin,
    /** Called when the number of sources became known or changed, for the count on the tab. */
    private readonly changed: () => void,
  ) {}

  /** How many sources the notebook has, once the list was read. */
  count(): number | null {
    return this.sources ? this.sources.length : null;
  }

  /** Shows or hides the tab's content. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active && (!this.sources || this.stale) && this.canLoad()) void this.load(false);
    else this.render();
  }

  /** Brings the tab up to date; with "reload" the list is read again, now or when the tab is next shown. */
  refresh(reload = false): void {
    const id = this.plugin.settings.notebook?.id;
    if (id !== this.notebookId) {
      this.notebookId = id;
      this.sources = null;
      this.problem = null;
      this.view.query = "";
      this.view.type = "";
      reload = true;
    }
    if (reload && !this.active) this.stale = true;
    if (reload && this.active && this.canLoad()) void this.load(false);
    else this.render();
  }

  /** The tab's actions, shown at the end of the tab bar: the ways to add to the notebook, spelled out. */
  renderActions(container: HTMLElement): void {
    const labelled = (icon: string, label: string, tip: string, work: () => void): void => {
      const button = container.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": tip } });
      setIcon(button.createSpan({ cls: "extendlm-button-icon" }), icon);
      button.createSpan({ text: label });
      button.addEventListener("click", work);
    };
    labelled("upload", t("sources_send_note"), t("sources_send_note_tip"), () => void this.plugin.sendActiveFile());
    labelled("paperclip", t("sources_add_file"), t("files_add_tip"), () => void this.plugin.addFiles());
    labelled("folder-input", t("import_folder"), t("import_folder_tip"), () => this.plugin.showImportFolder());
  }

  /**
   * The tab's tools, after the search field: the folders that are kept in sync once there is one, the
   * notebook's notes (import them, sync the linked ones), and reading the list of sources again.
   */
  private renderTools(row: HTMLElement): void {
    const tool = (icon: string, label: string, work: () => void, lit = false): void => {
      const button = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(button, icon);
      button.toggleClass("is-active", lit);
      button.addEventListener("click", work);
    };
    const synced = this.plugin.settings.watches.length;
    if (synced > 0) tool("folder-sync", tCount("watch_tip_on", synced), () => this.plugin.showSyncedFolders(), true);
    tool("download", t("notes_import"), () => void this.plugin.manageNotes("import"));
    tool("arrow-left-right", t("notes_sync"), () => void this.plugin.manageNotes("sync"));
    tool("refresh-cw", t("common_refresh"), () => void this.load(true));
  }

  /**
   * What a row offers besides its switch: reading the text, saving it into the vault as a note, and downloading
   * it as a Markdown file. What came from this vault opens its own file instead, and needs neither.
   */
  private renderRowActions(row: HTMLElement, source: NotebookSource): void {
    const actions = row.createSpan({ cls: "extendlm-source-actions" });
    const action = (icon: string, label: string, work: () => void): void => {
      const button = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(button, icon);
      button.addEventListener("click", (event) => {
        // The row is a label for its switch: a click on a button is not a click on the switch.
        event.preventDefault();
        event.stopPropagation();
        work();
      });
    };
    const own = this.plugin.vaultFileOf(source.id);
    if (own) {
      action("file-symlink", t("source_open_file", { path: own.path }), () => void this.plugin.showFile(own).catch((error: unknown) => this.plugin.report(error)));
      return;
    }
    action("eye", t("source_view"), () => new SourceModal(this.plugin.app, this.plugin, source).open());
    // While the source is saved, its save icon is a turning ring and waits.
    const save = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("source_save") } });
    if (this.saving.has(source.id)) {
      save.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
      save.disabled = true;
    } else {
      setIcon(save, "save");
    }
    save.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void this.saveFromRow(source);
    });
    action("download", t("source_download"), () => void this.plugin.downloadSource(source).catch((error: unknown) => this.plugin.report(error)));
  }

  /** Saves a source into the vault as a note; its row shows that it is being saved until it is done. */
  private async saveFromRow(source: NotebookSource): Promise<void> {
    if (this.saving.has(source.id)) return;
    this.saving.add(source.id);
    this.renderRows();
    try {
      await this.plugin.saveSource(source);
    } catch (error) {
      this.plugin.report(error);
    } finally {
      this.saving.delete(source.id);
      this.renderRows();
    }
  }

  /** "Importing…" with a spinner while files are sent to a notebook; the link opens what is sent right now. */
  renderImporting(): void {
    const el = this.importingEl;
    if (!el || !el.isConnected) return;
    const running = this.plugin.importsNow().length > 0;
    el.toggleClass("is-hidden", !running);
    if (running === el.childElementCount > 0) return;
    el.empty();
    if (!running) return;
    el.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
    const link = el.createEl("button", { cls: "extendlm-sources-link", text: t("importing_link"), attr: { "aria-label": t("importing_tip") } });
    link.addEventListener("click", () => this.plugin.showImporting());
  }

  private canLoad(): boolean {
    return this.plugin.session.isSignedIn() && this.plugin.settings.notebook !== undefined;
  }

  private async load(fresh: boolean): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.problem = null;
    this.render();
    try {
      this.sources = await this.plugin.sources(fresh);
    } catch (error) {
      this.problem = error;
    } finally {
      this.loading = false;
      this.render();
      this.changed();
    }
  }

  private render(): void {
    const el = this.el;
    const typedIn = this.searchEl;
    this.searchEl = null;
    this.bodyEl = null;
    el.empty();
    el.toggleClass("is-hidden", !this.active);
    this.importingEl = null;
    if (!this.active) return;

    // Right under the tab's buttons: what is on its way to a notebook, while it is.
    this.importingEl = el.createDiv({ cls: "extendlm-importing is-hidden" });
    this.renderImporting();
    // The search field, with the tab's tools after it: they are there whatever the list holds.
    const controls = el.createDiv({ cls: "extendlm-list-controls" });
    const top = controls.createDiv({ cls: "extendlm-list-search" });
    this.searchEl = renderSearch(top, this.view, () => this.renderRows());
    keepTyping(typedIn, this.searchEl);
    this.searchEl.disabled = this.loading || this.problem !== null || !this.sources || this.sources.length === 0;
    this.renderTools(top);
    const body = el.createDiv({ cls: "extendlm-pane-body" });
    if (this.loading) {
      renderListLoading(body, t("sources_loading"));
      return;
    }
    if (this.problem) {
      body.createDiv({ cls: "extendlm-problem", text: describeError(this.problem) });
      const help = errorHelp(this.problem);
      if (help) body.createDiv({ cls: "extendlm-muted", text: help });
      return;
    }
    if (!this.sources || this.sources.length === 0) {
      body.createDiv({ cls: "extendlm-muted", text: t("sources_empty") });
      return;
    }
    // The list can be searched, narrowed to one type of source and sorted. Gemini Notebook rarely says when a
    // source was added, so the orders by date are offered only when it does.
    const sources = this.sources;
    const view = this.view;
    const types = typeCounts(sources, listedSource);
    if (!types.has(view.type)) view.type = "";
    const orders = ordersFor(sources.map(listedSource));
    view.order = orderIn(this.plugin.settings.sourceOrder, orders);
    const row = controls.createDiv({ cls: "extendlm-list-row extendlm-list-actions" });
    renderTypeAndOrder(row, {
      view,
      total: sources.length,
      types,
      typeLabel: sourceTypeLabel,
      typeTip: t("sources_filter_tip"),
      orders,
      changed: (what) => {
        if (what === "order") {
          this.plugin.settings.sourceOrder = view.order;
          void this.plugin.saveSettings();
        }
        this.renderRows();
      },
    });
    // Several sources at once: a dialog lists them, to tick and save into one folder as notes. It starts
    // with the type and the order of this list.
    const several = row.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": t("sources_import") } });
    setIcon(several.createSpan({ cls: "extendlm-button-icon" }), "download");
    several.createSpan({ text: t("save_many_button") });
    several.addEventListener("click", () => void this.plugin.importSources({ type: view.type, order: view.order }));
    this.bodyEl = body;
    this.renderRows();
  }

  /** The rows of the list, as searched, narrowed and sorted now. */
  private renderRows(): void {
    const body = this.bodyEl;
    if (!body || !this.sources) return;
    body.empty();
    const shown = listed(this.sources, listedSource, this.view);
    if (shown.length === 0) body.createDiv({ cls: "extendlm-muted", text: t("list_no_match") });
    for (const source of shown) {
      // Gemini Notebook lists notes here too, but answers and Studio items never use a note: it gets no switch.
      const isNote = source.kind === "note";
      const row = body.createEl(isNote ? "div" : "label", { cls: "extendlm-source" });
      if (isNote) {
        row.createSpan({ cls: "extendlm-source-no-switch" });
      } else {
        const box = row.createEl("input", { type: "checkbox" });
        // A source that failed or is still being processed cannot be used: its switch is locked and empty.
        box.checked = source.ready && this.plugin.isSourceEnabled(source.id);
        box.disabled = !source.ready;
        box.addEventListener("change", () => void this.plugin.setSourceEnabled(source.id, box.checked));
      }
      // Hovering the title shows it in full: the row cuts a long one short.
      const fullTitle = source.title || t("notebook_untitled");
      row.createSpan({ cls: "extendlm-source-title", text: fullTitle, attr: { title: fullTitle } });
      if (isNote) row.createSpan({ cls: "extendlm-badge", text: t("sources_note_badge"), attr: { "aria-label": t("sources_note_hint") } });
      else if (source.failed) row.createSpan({ cls: "extendlm-badge is-failed", text: t("sources_failed"), attr: { "aria-label": t("sources_failed_hint") } });
      else if (!source.ready) row.createSpan({ cls: "extendlm-badge", text: t("sources_processing") });
      if (isNote || source.ready) this.renderRowActions(row, source);
    }
    body.createDiv({ cls: "extendlm-muted extendlm-list-hint", text: t("sources_toggle_hint") });
  }
}
