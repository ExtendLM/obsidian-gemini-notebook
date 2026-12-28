// The Studio items the plugin can generate and save: the tool that makes each, the options that tool
// requires with Gemini Notebook's own defaults first, and the file format it is saved in.

export type StudioKind = "audio" | "video" | "report" | "quiz" | "flashcards" | "mind_map" | "slide_deck" | "infographic";

type Chosen = Readonly<Record<string, string>>;

/** What a tool takes for an option. */
export type RequestValue = string | number | boolean | string[];

export interface StudioOption {
  key: string;
  /**
   * choice (the default): one of the values. toggle: "true" or "false". several: any of the values, at
   * least one, kept as a comma-separated list. text: what the user writes.
   */
  type?: "choice" | "toggle" | "several" | "text";
  /** Allowed values; the first is the default (for a toggle, whether it starts on). */
  values: readonly string[];
  /** several: the values that start selected. */
  defaults?: readonly string[];
  /** text: how long it may be. */
  maxLength?: number;
  /** The label's and the description's text keys, when the option's key alone does not say it. */
  label?: string;
  desc?: string;
  /** Whether the tool takes the option with these choices; always when absent. */
  sent?: (chosen: Chosen) => boolean;
  /** Whether the dialog shows it; an option that is sent without being shown goes at its default. */
  shown?: (chosen: Chosen) => boolean;
  /** Whether a value is on offer with these choices and this output language. */
  allows?: (value: string, chosen: Chosen, language: string) => boolean;
  /** The tool takes it as a number (minutes). */
  numeric?: boolean;
}

export interface StudioKindInfo {
  kind: StudioKind;
  tool: string;
  options: readonly StudioOption[];
  /** The tool refuses an empty prompt. */
  promptRequired: boolean;
  /** Lucide icon name. */
  icon: string;
}

export const STUDIO_KINDS: readonly StudioKindInfo[] = [
  {
    kind: "audio",
    tool: "generate_audio_overview",
    icon: "headphones",
    promptRequired: false,
    // As in Gemini Notebook's own dialog (Critique and Debate are gone from it): Brief has no length to choose,
    // though the tool still takes one; "Long" is for English deep dives; Immersive is sized in minutes.
    options: [
      { key: "format", values: ["deep_dive", "brief", "immersive"] },
      {
        key: "length",
        values: ["default", "short", "long"],
        sent: (chosen) => chosen.format !== "immersive",
        shown: (chosen) => chosen.format === "deep_dive",
        allows: (value, chosen, language) => value !== "long" || (chosen.format === "deep_dive" && language === "en"),
      },
      { key: "duration_minutes", values: ["5", "10", "20", "30", "40"], sent: (chosen) => chosen.format === "immersive", numeric: true },
    ],
  },
  {
    kind: "video",
    tool: "generate_video_overview",
    icon: "video",
    promptRequired: false,
    // Gemini Notebook's dialog offers Short (the tool's "vertical") and Explainer; a visual style goes with
    // Explainer only, and "Custom" needs a description of the style.
    options: [
      { key: "format", values: ["explainer", "vertical"] },
      {
        key: "visual_style",
        values: ["auto_select", "custom", "classic", "whiteboard", "kawaii", "anime", "watercolor", "retro_print", "heritage", "paper_craft"],
        sent: (chosen) => chosen.format === "explainer",
      },
      { key: "custom_visual_style", type: "text", values: [], maxLength: 4000, sent: (chosen) => chosen.format === "explainer" && chosen.visual_style === "custom" },
      { key: "review", type: "toggle", values: ["false"], label: "studio_option_review_notes", desc: "studio_option_review_notes_desc" },
    ],
  },
  {
    kind: "report",
    tool: "generate_report",
    icon: "file-text",
    promptRequired: true,
    options: [
      {
        key: "format",
        values: ["notebooks_artifact_type_briefing_doc", "notebooks_artifact_type_study_guide", "notebooks_artifact_type_blog_post", "notebooks_artifact_type_create_your_own"],
      },
    ],
  },
  {
    kind: "quiz",
    tool: "generate_quiz",
    icon: "circle-help",
    promptRequired: false,
    options: [
      { key: "count", values: ["standard", "fewer", "more"], label: "studio_option_count_questions" },
      { key: "difficulty", values: ["medium", "easy", "hard"] },
      { key: "include_images", type: "toggle", values: ["true"], desc: "studio_option_include_images_desc" },
      { key: "question_types", type: "several", values: ["multiple_choice", "multiple_select", "fill_in_blank", "short_answer"], defaults: ["multiple_choice", "multiple_select"] },
    ],
  },
  {
    kind: "flashcards",
    tool: "generate_flashcards",
    icon: "layers",
    promptRequired: false,
    options: [
      { key: "count", values: ["standard", "fewer", "more"], label: "studio_option_count_cards" },
      { key: "difficulty", values: ["medium", "easy", "hard"] },
    ],
  },
  { kind: "mind_map", tool: "generate_mind_map", icon: "git-fork", promptRequired: false, options: [] },
  {
    kind: "slide_deck",
    tool: "generate_slide_deck",
    icon: "presentation",
    promptRequired: false,
    options: [
      { key: "format", values: ["detailed_deck", "presenter_slides"] },
      { key: "length", values: ["default", "short"] },
      { key: "review", type: "toggle", values: ["false"], label: "studio_option_review_outline", desc: "studio_option_review_outline_desc" },
    ],
  },
  {
    kind: "infographic",
    tool: "generate_infographic",
    icon: "image",
    promptRequired: false,
    options: [
      { key: "orientation", values: ["landscape", "portrait", "square"] },
      { key: "visual_style", values: ["auto_select", "sketch_note", "bento_grid", "editorial", "professional", "instructional", "bricks", "clay", "anime", "kawaii", "scientific"] },
      { key: "detail_level", values: ["standard", "concise", "detailed"] },
    ],
  },
];

export const studioKindInfo = (kind: string): StudioKindInfo | undefined => STUDIO_KINDS.find((info) => info.kind === kind);

/** The options the dialog shows for these choices. */
export const shownOptions = (info: StudioKindInfo, chosen: Chosen): StudioOption[] => info.options.filter((option) => (option.sent?.(chosen) ?? true) && (option.shown?.(chosen) ?? true));

/** The values of an option that are on offer with these choices and this output language. */
export const optionValues = (option: StudioOption, chosen: Chosen, language: string): string[] => option.values.filter((value) => option.allows?.(value, chosen, language) ?? true);

/** What an option starts at: its first value, the values that start selected, or nothing for a text. */
export const optionDefault = (option: StudioOption): string => (option.type === "several" ? (option.defaults ?? option.values).join(",") : option.type === "text" ? "" : (option.values[0] ?? ""));

/** The values picked for a "several" option, in the option's own order. */
export const pickedValues = (option: StudioOption, chosen: Chosen): string[] => {
  const picked = new Set((chosen[option.key] ?? optionDefault(option)).split(",").filter(Boolean));
  return option.values.filter((value) => picked.has(value));
};

/**
 * What a request carries for these choices: every option the tool takes, a hidden one at its default, a
 * choice that is no longer on offer replaced by the default, and minutes as a number. A switch or a selection
 * that was left as Gemini Notebook has it is not sent at all, so an older ExtendLM extension, which does not
 * know these newer options, still takes the request.
 */
export const requestOptions = (info: StudioKindInfo, chosen: Chosen, language: string): Record<string, RequestValue> => {
  const sent: Record<string, RequestValue> = {};
  for (const option of info.options) {
    if (!(option.sent?.(chosen) ?? true)) continue;
    if (option.type === "toggle") {
      const value = chosen[option.key] ?? optionDefault(option);
      if (value !== optionDefault(option)) sent[option.key] = value === "true";
    } else if (option.type === "several") {
      const picked = pickedValues(option, chosen);
      if (picked.join(",") !== optionDefault(option)) sent[option.key] = picked;
    } else if (option.type === "text") {
      const text = (chosen[option.key] ?? "").trim();
      if (text) sent[option.key] = text;
    } else {
      const offered = optionValues(option, chosen, language);
      const picked = (option.shown?.(chosen) ?? true) ? chosen[option.key] : undefined;
      const value = picked !== undefined && offered.includes(picked) ? picked : (offered[0] ?? "");
      sent[option.key] = option.numeric ? Number(value) : value;
    }
  }
  return sent;
};

/** A text option that is shown and still empty: the request cannot go without it. */
export const missingText = (info: StudioKindInfo, chosen: Chosen): StudioOption | undefined =>
  shownOptions(info, chosen).find((option) => option.type === "text" && !(chosen[option.key] ?? "").trim());

/** How each kind of Studio item is exported and stored in the vault. Kinds made elsewhere (tables, comics) too. */
export const STUDIO_SAVE_FORMATS: Readonly<Record<string, { format: string; extension: string; text: boolean }>> = {
  audio: { format: "m4a", extension: "m4a", text: false },
  video: { format: "mp4", extension: "mp4", text: false },
  report: { format: "markdown", extension: "md", text: true },
  quiz: { format: "markdown", extension: "md", text: true },
  flashcards: { format: "markdown", extension: "md", text: true },
  // Saved as a note with a diagram, made from the exported tree.
  mind_map: { format: "json", extension: "md", text: true },
  slide_deck: { format: "pdf", extension: "pdf", text: false },
  infographic: { format: "png", extension: "png", text: false },
  data_table: { format: "csv", extension: "csv", text: true },
  comic: { format: "pdf", extension: "pdf", text: false },
};
