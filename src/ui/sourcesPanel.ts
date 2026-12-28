// The sidebar's Sources tab: what is in the notebook, with a switch per source. Sources that are switched off
// are left out of questions and Studio items. The list is read when the tab is first shown.

import { setIcon } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import { isSendable } from "../main";
import type { NotebookSource } from "../mcp/api";
import { describeError, errorHelp } from "../messages";
import { pickVaultFile } from "./fileSuggest";
import { SourceModal } from "./sourceModal";

export class SourcesPanel {
  private active = false;
  private sources: NotebookSource[] | null = null;
  /** The notebook's sources changed while the tab was not shown: read them again when it is. */
  private stale = false;
  private loading = false;
  private problem: unknown = null;
  private notebookId: string | undefined;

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
      reload = true;
    }
    if (reload && !this.active) this.stale = true;
    if (reload && this.active && this.canLoad()) void this.load(false);
    else this.render();
  }

  /** The tab's actions, shown at the end of the tab bar: the two ways to add to the notebook, spelled out. */
  renderActions(container: HTMLElement): void {
    const labelled = (icon: string, label: string, tip: string, work: () => void): void => {
      const button = container.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": tip } });
      setIcon(button.createSpan({ cls: "extendlm-button-icon" }), icon);
      button.createSpan({ text: label });
      button.addEventListener("click", work);
    };
    labelled("upload", t("sources_send_note"), t("sources_send_note_tip"), () => void this.plugin.sendActiveFile());
    labelled("paperclip", t("sources_add_file"), t("sources_pick_file"), () => {
      void pickVaultFile(this.plugin.app, t("sources_pick_file"), isSendable).then((file) => (file ? this.plugin.sendFiles([file], "source") : undefined));
    });
    const importSources = container.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("sources_import") } });
    setIcon(importSources, "book-down");
    importSources.addEventListener("click", () => void this.plugin.importSources());
    for (const action of ["import", "sync"] as const) {
      const label = t(action === "import" ? "notes_import" : "notes_sync");
      const button = container.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(button, action === "import" ? "download" : "arrow-left-right");
      button.addEventListener("click", () => void this.plugin.manageNotes(action));
    }
    const reload = container.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("common_refresh") } });
    setIcon(reload, "refresh-cw");
    reload.addEventListener("click", () => void this.load(true));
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
    action("save", t("source_save"), () => void this.plugin.saveSource(source).catch((error: unknown) => this.plugin.report(error)));
    action("download", t("source_download"), () => void this.plugin.downloadSource(source).catch((error: unknown) => this.plugin.report(error)));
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
    el.empty();
    el.toggleClass("is-hidden", !this.active);
    if (!this.active) return;

    const body = el.createDiv({ cls: "extendlm-pane-body" });
    if (this.loading) {
      body.createDiv({ cls: "extendlm-muted", text: t("sources_loading") });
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
    for (const source of this.sources) {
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
      row.createSpan({ cls: "extendlm-source-title", text: source.title || t("notebook_untitled") });
      if (isNote) row.createSpan({ cls: "extendlm-badge", text: t("sources_note_badge"), attr: { "aria-label": t("sources_note_hint") } });
      else if (source.failed) row.createSpan({ cls: "extendlm-badge is-failed", text: t("sources_failed"), attr: { "aria-label": t("sources_failed_hint") } });
      else if (!source.ready) row.createSpan({ cls: "extendlm-badge", text: t("sources_processing") });
      if (isNote || source.ready) this.renderRowActions(row, source);
    }
    body.createDiv({ cls: "extendlm-muted extendlm-list-hint", text: t("sources_toggle_hint") });
  }
}
