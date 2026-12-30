// The limits of the Gemini Notebook plan and the usage of the account: how many sources a notebook takes and
// how many it has, how many notebooks, and how much of the usage windows is left.

import { Modal, Setting, type App } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";
import type { LimitsReading } from "../main";
import { describeError, errorHelp } from "../messages";
import { kindLabel } from "./studioPanel";

/** The metered actions, by the kind of Studio item each makes. */
const ACTION_KINDS: Record<string, string> = {
  audio_overview: "audio",
  video_overview: "video",
  slide_deck: "slide_deck",
  infographic: "infographic",
  report: "report",
  mind_map: "mind_map",
  data_table: "data_table",
  flashcards: "flashcards",
  quiz: "quiz",
  comic_one_page: "comic",
  comic_medium: "comic",
  comic_long: "comic",
};

const actionLabel = (action: string): string => (action === "chat" ? t("chat_section") : action.endsWith("_research") ? t("limits_action_research") : kindLabel(ACTION_KINDS[action] ?? action));

class LimitsModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("limits_title"));
    this.modalEl.addClass("extendlm-limits-modal");
    void this.load();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private async load(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    const waiting = el.createDiv({ cls: "extendlm-thinking" });
    waiting.createSpan({ cls: "extendlm-spinner", attr: { "aria-hidden": "true" } });
    waiting.createSpan({ text: t("limits_loading") });
    try {
      const reading = await this.plugin.readLimits();
      el.empty();
      this.show(reading);
    } catch (error) {
      el.empty();
      el.createDiv({ cls: "extendlm-problem", text: describeError(error) });
      const help = errorHelp(error);
      if (help) el.createDiv({ cls: "extendlm-muted", text: help });
    }
    new Setting(el)
      .addButton((button) => button.setButtonText(t("common_refresh")).onClick(() => void this.load()))
      .addButton((button) => button.setButtonText(t("common_close")).onClick(() => this.close()));
  }

  private show(reading: LimitsReading): void {
    const el = this.contentEl;
    const row = (name: string, value: string, desc?: string): void => {
      const setting = new Setting(el).setName(name);
      if (desc) setting.setDesc(desc);
      setting.controlEl.createSpan({ cls: "extendlm-limit-value", text: value });
    };
    /** "47 of 300", or the one of the two that is known. */
    const share = (count: number | undefined, limit: number | undefined): string =>
      count !== undefined && limit !== undefined ? t("limits_of", { count, limit }) : String(limit ?? count ?? t("limits_unknown"));
    const { limits, usage } = reading;
    // Gemini Notebook does not name the plan of every account: then there is nothing to say about it.
    const plan = limits.planName ?? limits.tier;
    if (plan) row(t("limits_plan"), plan);
    row(
      reading.notebook ? t("limits_sources", { notebook: reading.notebook }) : t("limits_sources_any"),
      share(reading.sources, limits.sourceLimit),
      limits.sourceLimit !== undefined ? t("limits_sources_desc", { limit: limits.sourceLimit }) : undefined,
    );
    row(t("limits_notebooks"), share(reading.notebooks, limits.notebookLimit), limits.notebookLimit !== undefined ? t("limits_notebooks_desc", { limit: limits.notebookLimit }) : undefined);
    if (!usage || usage.status === "unavailable") {
      new Setting(el).setName(t("limits_usage")).setDesc(t("limits_usage_unavailable"));
      return;
    }
    if (usage.status === "not_metered") {
      new Setting(el).setName(t("limits_usage")).setDesc(t("limits_usage_not_metered"));
      return;
    }
    for (const window of usage.windows) {
      const when = window.resetsAt !== undefined ? new Date(window.resetsAt).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
      row(t(window.kind === "five_hour" ? "limits_five_hour" : "limits_weekly"), t("limits_left", { percent: Math.round(window.remainingPercent) }), when ? t("limits_resets", { when }) : undefined);
    }
    // What there is not enough left for now, each named once.
    if (usage.exhausted.length > 0) new Setting(el).setName(t("limits_exhausted")).setDesc([...new Set(usage.exhausted.map(actionLabel))].join(", "));
  }
}

export const showLimitsDialog = (app: App, plugin: ExtendLMPlugin): void => new LimitsModal(app, plugin).open();
