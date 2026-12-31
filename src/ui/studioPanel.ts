// The sidebar's Studio tab: a button per kind of item to make, and the notebook's Studio items with their state:
// save one into the vault or several at once, open the saved file, play audio, delete it. The list can be
// searched, narrowed to one type and sorted. It is read when the tab is first shown.

import { Notice, setIcon, TFile } from "obsidian";

import { t, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import { listed, orderIn, ordersFor, typeCounts, type Listed, type ListView } from "../listView";
import type { Artifact } from "../mcp/api";
import { describeError, errorHelp } from "../messages";
import { STUDIO_KINDS, studioKindInfo } from "../studioKinds";
import { keepTyping, renderListLoading, renderSearch, renderTypeAndOrder } from "./listControls";
import { renderSourcesLink } from "./sourcesLink";

const KIND_LABELS = new Set(["audio", "video", "report", "quiz", "flashcards", "mind_map", "slide_deck", "infographic", "data_table", "comic"]);

export const kindLabel = (kind: string): string => t((KIND_LABELS.has(kind) ? "studio_kind_" + kind : "studio_kind_other") as MessageKey);

/** The type an item is listed under: its kind, and "other" for every kind the plugin has no word for. */
export const kindKey = (kind: string): string => (KIND_LABELS.has(kind) ? kind : "other");

/** A Studio item as a list sees it. */
export const listedArtifact = (artifact: Artifact): Listed => ({ title: artifact.title || kindLabel(artifact.kind), type: kindKey(artifact.kind), date: artifact.createdAt });

export class StudioPanel {
  private active = false;
  private artifacts: Artifact[] | null = null;
  /** The notebook's items changed while the tab was not shown: read them again when it is. */
  private stale = false;
  private loading = false;
  private problem: unknown = null;
  private notebookId: string | undefined;
  private busy = new Set<string>();
  /** What the list shows of the items: the searched words, the one type, the order. */
  private readonly view: ListView = { query: "", type: "", order: "newest" };
  private searchEl: HTMLInputElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private sourcesLinkEl: HTMLElement | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly plugin: ExtendLMPlugin,
    /** Called when the number of items became known or changed, for the count on the tab. */
    private readonly changed: () => void,
  ) {}

  /** How many Studio items the notebook has, once the list was read. */
  count(): number | null {
    return this.artifacts ? this.artifacts.length : null;
  }

  /** Shows or hides the tab's content. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active && (!this.artifacts || this.stale) && this.canLoad()) void this.load();
    else this.render();
  }

  /** Brings the tab up to date; with "reload" the list is read again, now or when the tab is next shown. */
  refresh(reload = false): void {
    const id = this.plugin.settings.notebook?.id;
    if (id !== this.notebookId) {
      this.notebookId = id;
      this.artifacts = null;
      this.problem = null;
      this.view.query = "";
      this.view.type = "";
      reload = true;
    }
    if (reload && !this.active) this.stale = true;
    if (reload && this.active && this.canLoad()) void this.load();
    else this.render();
  }

  /** The tab's action, shown at the end of the tab bar. */
  renderActions(container: HTMLElement): void {
    const reload = container.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("common_refresh") } });
    setIcon(reload, "refresh-cw");
    reload.addEventListener("click", () => void this.load().then(() => this.plugin.checkStudio(true)));
  }

  private canLoad(): boolean {
    return this.plugin.session.isSignedIn() && this.plugin.settings.notebook !== undefined;
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.problem = null;
    this.render();
    try {
      this.artifacts = await this.plugin.artifacts();
    } catch (error) {
      this.problem = error;
    } finally {
      this.loading = false;
      this.render();
      this.changed();
    }
  }

  /** The saved file of an item, when it was saved from here and is still in the vault. */
  private savedFile(artifact: Artifact): TFile | null {
    const notebook = this.plugin.settings.notebook;
    const path = notebook && this.plugin.tracker.savedPath(notebook, artifact.id);
    const file = path ? this.plugin.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? file : null;
  }

  /** The "Sources" link in the heading says what is chosen now. */
  renderSourcesLink(): void {
    const el = this.sourcesLinkEl;
    if (!el || !el.isConnected) return;
    el.empty();
    renderSourcesLink(el, this.plugin);
  }

  private async run(artifact: Artifact, work: () => Promise<void>): Promise<void> {
    if (this.busy.has(artifact.id)) return;
    this.busy.add(artifact.id);
    this.render();
    try {
      await work();
    } catch (error) {
      this.plugin.report(error);
    } finally {
      this.busy.delete(artifact.id);
      this.render();
      this.changed();
    }
  }

  private async saved(artifact: Artifact): Promise<TFile | null> {
    const existing = this.savedFile(artifact);
    if (existing) return existing;
    await this.plugin.saveArtifact(artifact);
    return this.savedFile(artifact);
  }

  /** Keep both downloads together. Auto-download is available before the first item is ready. */
  private renderDownloads(parent: HTMLElement, artifacts?: Artifact[]): void {
    const actions = parent.createDiv({ cls: "extendlm-studio-downloads" });
    if (artifacts) {
      const several = actions.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": t("studio_save_many_tip") } });
      setIcon(several.createSpan({ cls: "extendlm-button-icon" }), "download");
      several.createSpan({ cls: "extendlm-download-label", text: t("save_many_button") });
      several.addEventListener("click", () => void this.plugin.saveArtifacts(artifacts, { type: this.view.type, order: this.view.order }));
    }

    const folder = this.plugin.studioDownloadFolder();
    const auto = actions.createEl("button", { cls: "extendlm-small-button extendlm-auto-download", attr: { "aria-haspopup": "dialog" } });
    auto.disabled = !this.plugin.settings.notebook;
    auto.toggleClass("is-active", folder !== null);
    setIcon(auto.createSpan({ cls: "extendlm-button-icon" }), "folder-down");
    auto.createSpan({ cls: "extendlm-download-label", text: t("studio_auto") });
    if (folder !== null) {
      const path = folder || t("studio_vault_root");
      auto.createSpan({ cls: "extendlm-auto-folder", text: path });
      auto.setAttribute("aria-label", t("studio_auto_current", { folder: path }));
    }
    auto.addEventListener("click", () => void this.plugin.configureStudioDownloads().catch((error: unknown) => this.plugin.report(error)));
  }

  private render(): void {
    const el = this.el;
    const typedIn = this.searchEl;
    this.searchEl = null;
    this.bodyEl = null;
    el.empty();
    el.toggleClass("is-hidden", !this.active);
    if (!this.active) return;

    // One button per kind of item: a click opens the dialog on that kind.
    const generateHeading = el.createDiv({ cls: "extendlm-section-row" });
    generateHeading.createDiv({ cls: "extendlm-section-label", text: t("generate_button") });
    // Which sources a new item is made from: the same choice as for questions.
    this.sourcesLinkEl = generateHeading.createSpan();
    this.renderSourcesLink();
    const kinds = el.createDiv({ cls: "extendlm-kinds" });
    for (const info of STUDIO_KINDS) {
      const button = kinds.createEl("button", { cls: "extendlm-kind", attr: { "aria-label": kindLabel(info.kind) } });
      setIcon(button.createSpan({ cls: "extendlm-button-icon" }), info.icon);
      button.createSpan({ cls: "extendlm-kind-label", text: t(("studio_short_" + info.kind) as MessageKey) });
      button.addEventListener("click", () => this.plugin.openGenerate(info.kind));
    }

    if (this.loading || this.problem || !this.artifacts?.length) {
      this.renderDownloads(el);
      const body = el.createDiv({ cls: "extendlm-pane-body" });
      if (this.loading) {
        renderListLoading(body, t("studio_loading"));
      } else if (this.problem) {
        body.createDiv({ cls: "extendlm-problem", text: describeError(this.problem) });
        const help = errorHelp(this.problem);
        if (help) body.createDiv({ cls: "extendlm-muted", text: help });
      } else {
        body.createDiv({ cls: "extendlm-muted", text: t("studio_empty") });
      }
      return;
    }
    // The list can be searched, narrowed to one type of item and sorted. Only types the notebook has are
    // offered, and the orders by date only when the items say when they were made.
    const artifacts = this.artifacts;
    const view = this.view;
    const types = typeCounts(artifacts, listedArtifact);
    if (!types.has(view.type)) view.type = "";
    const orders = ordersFor(artifacts.map(listedArtifact));
    view.order = orderIn(this.plugin.settings.studioOrder, orders);
    const controls = el.createDiv({ cls: "extendlm-list-controls extendlm-studio-filter" });
    const top = controls.createDiv({ cls: "extendlm-list-search" });
    this.searchEl = renderSearch(top, view, () => this.renderRows());
    keepTyping(typedIn, this.searchEl);
    renderTypeAndOrder(top, {
      view,
      total: artifacts.length,
      types,
      typeLabel: kindLabel,
      typeTip: t("studio_filter_tip"),
      orders,
      changed: (what) => {
        if (what === "order") {
          this.plugin.settings.studioOrder = view.order;
          void this.plugin.saveSettings();
        }
        this.renderRows();
      },
    });
    this.renderDownloads(controls, artifacts);
    this.bodyEl = el.createDiv({ cls: "extendlm-pane-body" });
    this.renderRows();
  }

  /** The rows of the list, as searched, narrowed and sorted now. */
  private renderRows(): void {
    const body = this.bodyEl;
    if (!body || !this.artifacts) return;
    body.empty();
    const shown = listed(this.artifacts, listedArtifact, this.view);
    if (shown.length === 0) body.createDiv({ cls: "extendlm-muted", text: t("list_no_match") });
    for (const artifact of shown) this.renderItem(body, artifact);
  }

  private renderItem(body: HTMLElement, artifact: Artifact): void {
    // While an item is exported and written into the vault, by a click here or by itself once it is ready,
    // its save icon turns into a ring, its line says so, and its buttons wait.
    const saving = this.plugin.tracker.isSaving(artifact.id);
    const row = body.createDiv({ cls: "extendlm-artifact is-" + artifact.lifecycle });
    row.toggleClass("is-saving", saving);
    setIcon(row.createSpan({ cls: "extendlm-artifact-icon" }), studioKindInfo(artifact.kind)?.icon ?? "sparkles");
    const text = row.createDiv({ cls: "extendlm-artifact-text" });
    // Hovering the title shows it in full: the row cuts a long one short.
    const fullTitle = artifact.title || kindLabel(artifact.kind);
    text.createDiv({ cls: "extendlm-artifact-title", text: fullTitle, attr: { title: fullTitle } });
    text.createDiv({ cls: "extendlm-muted", text: kindLabel(artifact.kind) + " · " + (saving ? t("studio_saving_row") : t(("studio_lifecycle_" + artifact.lifecycle) as MessageKey)) });

    const actions = row.createDiv({ cls: "extendlm-artifact-actions" });
    const button = (icon: string, label: string, work: () => Promise<void>, turning = false): void => {
      const el = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      if (turning) el.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
      else setIcon(el, icon);
      el.disabled = saving || this.busy.has(artifact.id);
      el.addEventListener("click", () => void this.run(artifact, work));
    };
    if (artifact.lifecycle === "ready") {
      const file = this.savedFile(artifact);
      if (artifact.kind === "mind_map") button("layout-dashboard", t("canvas_save"), () => this.plugin.saveCanvas(artifact));
      if (file) {
        button("file-symlink", t("studio_open"), () => this.plugin.showFile(file));
        button(
          "download",
          t("studio_save_copy"),
          async () => {
            await this.plugin.saveArtifact(artifact, true);
          },
          saving,
        );
      } else {
        button(
          "download",
          t("studio_save"),
          async () => {
            const saved = await this.saved(artifact);
            if (saved) new Notice(t("studio_saved", { title: artifact.title, path: saved.path }));
          },
          saving,
        );
      }
    }
    button("trash-2", t("common_delete"), async () => {
      if (!(await this.plugin.deleteArtifact(artifact))) return;
      this.artifacts = (this.artifacts ?? []).filter((candidate) => candidate.id !== artifact.id);
    });
  }
}
