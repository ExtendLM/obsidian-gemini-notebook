// The sidebar's Sources section: what is in the notebook, with a switch per source. Sources that are
// switched off are left out of questions and Studio items. The list is read when the section is opened.

import { setIcon } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import { isSendable } from "../main";
import type { NotebookSource } from "../mcp/api";
import { describeError, errorHelp } from "../messages";
import { pickVaultFile } from "./fileSuggest";

export class SourcesPanel {
  private expanded = false;
  private sources: NotebookSource[] | null = null;
  private loading = false;
  private problem: unknown = null;
  private notebookId: string | undefined;

  constructor(
    private readonly el: HTMLElement,
    private readonly plugin: ExtendLMPlugin,
  ) {}

  /** Brings the section up to date; with "reload" the list is read again when the section is open. */
  refresh(reload = false): void {
    const id = this.plugin.settings.notebook?.id;
    if (id !== this.notebookId) {
      this.notebookId = id;
      this.sources = null;
      this.problem = null;
      reload = true;
    }
    if (reload && this.expanded && this.plugin.session.isSignedIn() && id !== undefined) void this.load(false);
    else this.render();
  }

  private async load(fresh: boolean): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.problem = null;
    this.render();
    try {
      this.sources = await this.plugin.sources(fresh);
    } catch (error) {
      this.problem = error;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private render(): void {
    const el = this.el;
    el.empty();
    el.toggleClass("is-hidden", !this.plugin.session.isSignedIn() || this.plugin.settings.notebook === undefined);

    const header = el.createDiv({ cls: "extendlm-section-header", attr: { role: "button", tabindex: "0", "aria-expanded": String(this.expanded), "aria-label": t("sources_show") } });
    setIcon(header.createSpan({ cls: "extendlm-chevron" }), this.expanded ? "chevron-down" : "chevron-right");
    header.createSpan({ cls: "extendlm-section-title", text: t("sources_title") });
    if (this.sources) header.createSpan({ cls: "extendlm-badge", text: String(this.sources.length) });
    const toggle = (): void => {
      this.expanded = !this.expanded;
      if (this.expanded && !this.sources) void this.load(false);
      else this.render();
    };
    header.addEventListener("click", toggle);
    header.addEventListener("keydown", (event) => {
      if (event.target !== header || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      toggle();
    });
    const actions = header.createSpan({ cls: "extendlm-section-actions" });
    // The two ways to add to the notebook from here are spelled out, not hidden behind icons.
    const labelled = (icon: string, label: string, tip: string, work: () => void): void => {
      const button = actions.createEl("button", { cls: "extendlm-small-button", attr: { "aria-label": tip } });
      setIcon(button.createSpan({ cls: "extendlm-button-icon" }), icon);
      button.createSpan({ text: label });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        work();
      });
    };
    labelled("upload", t("sources_send_note"), t("command_send_note"), () => this.plugin.sendActiveFile());
    labelled("paperclip", t("sources_add_file"), t("sources_pick_file"), () => {
      void pickVaultFile(this.plugin.app, t("sources_pick_file"), isSendable).then((file) => (file ? this.plugin.sendFiles([file], "source") : undefined));
    });
    const reload = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("common_refresh") } });
    setIcon(reload, "refresh-cw");
    reload.addEventListener("click", (event) => {
      event.stopPropagation();
      this.expanded = true;
      void this.load(true);
    });
    if (!this.expanded) return;

    const body = el.createDiv({ cls: "extendlm-section-body" });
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
      const row = body.createEl("label", { cls: "extendlm-source" });
      const box = row.createEl("input", { type: "checkbox" });
      box.checked = this.plugin.isSourceEnabled(source.id);
      box.addEventListener("change", () => void this.plugin.setSourceEnabled(source.id, box.checked));
      row.createSpan({ cls: "extendlm-source-title", text: source.title || t("notebook_untitled") });
      if (source.kind === "note") row.createSpan({ cls: "extendlm-badge", text: t("sources_note_badge") });
      if (!source.ready) row.createSpan({ cls: "extendlm-badge", text: t("sources_processing") });
    }
    body.createDiv({ cls: "extendlm-muted", text: t("sources_toggle_hint") });
  }
}
