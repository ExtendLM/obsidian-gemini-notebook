// The Studio items the plugin can generate and save: the tool that makes each, the options that tool
// requires with Gemini Notebook's own defaults first, and the file format it is saved in.

export type StudioKind = "audio" | "video" | "report" | "quiz" | "flashcards" | "mind_map" | "slide_deck" | "infographic";

export interface StudioOption {
  key: string;
  /** Allowed values; the first is the default. */
  values: readonly string[];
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
    options: [
      { key: "format", values: ["deep_dive", "brief", "critique", "debate"] },
      { key: "length", values: ["default", "short", "long"] },
    ],
  },
  { kind: "video", tool: "generate_video_overview", icon: "video", promptRequired: false, options: [{ key: "format", values: ["explainer", "brief", "vertical"] }] },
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
      { key: "count", values: ["standard", "fewer", "more"] },
      { key: "difficulty", values: ["medium", "easy", "hard"] },
    ],
  },
  {
    kind: "flashcards",
    tool: "generate_flashcards",
    icon: "layers",
    promptRequired: false,
    options: [
      { key: "count", values: ["standard", "fewer", "more"] },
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
