// The sidebar's Studio section: the notebook's Studio items with their state, and for each one saving it into
// the vault, opening the saved file, playing audio, and deleting it. The list is read when the section is opened.

import { Notice, setIcon, TFile } from "obsidian";

import { t, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import type { Artifact } from "../mcp/api";
import { describeError, errorHelp } from "../messages";
import { STUDIO_KINDS, studioKindInfo } from "../studioKinds";

const KIND_LABELS = new Set(["audio", "video", "report", "quiz", "flashcards", "mind_map", "slide_deck", "infographic", "data_table", "comic"]);

export const kindLabel = (kind: string): string => t((KIND_LABELS.has(kind) ? "studio_kind_" + kind : "studio_kind_other") as MessageKey);

export class StudioPanel {
  private expanded = false;
  private artifacts: Artifact[] | null = null;
  private loading = false;
  private problem: unknown = null;
  private notebookId: string | undefined;
  private busy = new Set<string>();
  /** The item whose audio player is shown, with the saved file's address. */
  private playing: { id: string; url: string } | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly plugin: ExtendLMPlugin,
  ) {}

  /** Brings the section up to date; with "reload" the list is read again when the section is open. */
  refresh(reload = false): void {
    const id = this.plugin.settings.notebook?.id;
    if (id !== this.notebookId) {
      this.notebookId = id;
      this.artifacts = null;
      this.problem = null;
      this.playing = null;
      reload = true;
    }
    if (reload && this.expanded && this.plugin.session.isSignedIn() && id !== undefined) void this.load();
    else this.render();
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.problem = null;
    this.render();
    try {
      this.artifacts = await this.plugin.artifacts();
    } catch (error) {
      this.problem = error;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  /** The saved file of an item, when it was saved from here and is still in the vault. */
  private savedFile(artifact: Artifact): TFile | null {
    const path = this.plugin.tracker.jobFor(artifact.id)?.path;
    const file = path ? this.plugin.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? file : null;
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
    }
  }

  private async saved(artifact: Artifact): Promise<TFile | null> {
    const existing = this.savedFile(artifact);
    if (existing) return existing;
    await this.plugin.saveArtifact(artifact);
    return this.savedFile(artifact);
  }

  private render(): void {
    const el = this.el;
    el.empty();
    el.toggleClass("is-hidden", !this.plugin.session.isSignedIn() || this.plugin.settings.notebook === undefined);

    const header = el.createDiv({ cls: "extendlm-section-header", attr: { role: "button", tabindex: "0", "aria-expanded": String(this.expanded), "aria-label": t("studio_show") } });
    setIcon(header.createSpan({ cls: "extendlm-chevron" }), this.expanded ? "chevron-down" : "chevron-right");
    header.createSpan({ cls: "extendlm-section-title", text: t("studio_title") });
    if (this.artifacts) header.createSpan({ cls: "extendlm-badge", text: String(this.artifacts.length) });
    const toggle = (): void => {
      this.expanded = !this.expanded;
      if (this.expanded && !this.artifacts) void this.load();
      else this.render();
    };
    header.addEventListener("click", toggle);
    header.addEventListener("keydown", (event) => {
      if (event.target !== header || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      toggle();
    });
    const actions = header.createSpan({ cls: "extendlm-section-actions" });
    const reload = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("common_refresh") } });
    setIcon(reload, "refresh-cw");
    reload.addEventListener("click", (event) => {
      event.stopPropagation();
      this.expanded = true;
      void this.load().then(() => this.plugin.checkStudio(true));
    });

    // One button per kind of item, always in view: a click opens the dialog on that kind.
    const kinds = el.createDiv({ cls: "extendlm-kinds" });
    for (const info of STUDIO_KINDS) {
      const button = kinds.createEl("button", { cls: "extendlm-kind", attr: { "aria-label": kindLabel(info.kind) } });
      setIcon(button.createSpan({ cls: "extendlm-button-icon" }), info.icon);
      button.createSpan({ cls: "extendlm-kind-label", text: t(("studio_short_" + info.kind) as MessageKey) });
      button.addEventListener("click", () => this.plugin.openGenerate(info.kind));
    }
    if (!this.expanded) return;

    const body = el.createDiv({ cls: "extendlm-section-body" });
    if (this.loading) {
      body.createDiv({ cls: "extendlm-muted", text: t("studio_loading") });
      return;
    }
    if (this.problem) {
      body.createDiv({ cls: "extendlm-problem", text: describeError(this.problem) });
      const help = errorHelp(this.problem);
      if (help) body.createDiv({ cls: "extendlm-muted", text: help });
      return;
    }
    if (!this.artifacts || this.artifacts.length === 0) {
      body.createDiv({ cls: "extendlm-muted", text: t("studio_empty") });
      return;
    }
    for (const artifact of this.artifacts) this.renderItem(body, artifact);
  }

  private renderItem(body: HTMLElement, artifact: Artifact): void {
    const row = body.createDiv({ cls: "extendlm-artifact is-" + artifact.lifecycle });
    setIcon(row.createSpan({ cls: "extendlm-artifact-icon" }), studioKindInfo(artifact.kind)?.icon ?? "sparkles");
    const text = row.createDiv({ cls: "extendlm-artifact-text" });
    text.createDiv({ cls: "extendlm-artifact-title", text: artifact.title || kindLabel(artifact.kind) });
    text.createDiv({ cls: "extendlm-muted", text: kindLabel(artifact.kind) + " · " + t(("studio_lifecycle_" + artifact.lifecycle) as MessageKey) });

    const actions = row.createDiv({ cls: "extendlm-artifact-actions" });
    const button = (icon: string, label: string, work: () => Promise<void>): void => {
      const el = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(el, icon);
      el.disabled = this.busy.has(artifact.id);
      el.addEventListener("click", () => void this.run(artifact, work));
    };
    if (artifact.lifecycle === "ready") {
      const file = this.savedFile(artifact);
      if (artifact.kind === "audio") {
        button("play", t("studio_play"), async () => {
          const saved = await this.saved(artifact);
          if (saved) this.playing = { id: artifact.id, url: this.plugin.app.vault.getResourcePath(saved) };
        });
      }
      if (file) {
        button("file-symlink", t("studio_open"), async () => {
          await this.plugin.app.workspace.getLeaf(false).openFile(file);
        });
      } else {
        button("download", t("studio_save"), async () => {
          const saved = await this.saved(artifact);
          if (saved) new Notice(t("studio_saved", { title: artifact.title, path: saved.path }));
        });
      }
    }
    button("trash-2", t("common_delete"), async () => {
      if (!(await this.plugin.deleteArtifact(artifact))) return;
      if (this.playing?.id === artifact.id) this.playing = null;
      this.artifacts = (this.artifacts ?? []).filter((candidate) => candidate.id !== artifact.id);
    });

    if (this.playing?.id === artifact.id) {
      const player = body.createEl("audio", { cls: "extendlm-player", attr: { controls: "true", src: this.playing.url } });
      void player.play().catch(() => undefined);
    }
  }
}
