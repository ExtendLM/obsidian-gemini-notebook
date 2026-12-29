// The Studio items the plugin can generate and save: the tool that makes each, the options that tool
// requires with Gemini Notebook's own defaults first, and the file format it is saved in.

import builtIn from "./studio.json";
import { parseStudioConfig, type StudioCondition, type StudioConfig, type StudioKind, type StudioLanguage, type StudioOption } from "./studioConfig";

export type { StudioKind, StudioLanguage, StudioOption } from "./studioConfig";

type Chosen = Readonly<Record<string, string>>;

/** What a tool takes for an option. */
export type RequestValue = string | number | boolean | string[];

export interface StudioKindInfo {
  kind: StudioKind;
  tool: string;
  options: readonly StudioOption[];
  /** The tool refuses an empty prompt. */
  promptRequired: boolean;
  /** Lucide icon name. */
  icon: string;
}

// What the plugin knows about each kind by itself. The options come from the Studio config.
const KINDS: readonly Omit<StudioKindInfo, "options">[] = [
  { kind: "audio", tool: "generate_audio_overview", icon: "headphones", promptRequired: false },
  { kind: "video", tool: "generate_video_overview", icon: "video", promptRequired: false },
  { kind: "report", tool: "generate_report", icon: "file-text", promptRequired: true },
  { kind: "quiz", tool: "generate_quiz", icon: "circle-help", promptRequired: false },
  { kind: "flashcards", tool: "generate_flashcards", icon: "layers", promptRequired: false },
  { kind: "mind_map", tool: "generate_mind_map", icon: "git-fork", promptRequired: false },
  { kind: "slide_deck", tool: "generate_slide_deck", icon: "presentation", promptRequired: false },
  { kind: "infographic", tool: "generate_infographic", icon: "image", promptRequired: false },
];

/** The copy of the config that ships with the plugin: what is offered until a newer one was read. */
export const BUILT_IN_STUDIO_CONFIG: StudioConfig = parseStudioConfig(builtIn) ?? { kinds: {}, labels: {} };

/** The kinds with the options of a config; a kind the config leaves out, or has wrong, keeps the built-in ones. */
export const studioKindsFrom = (config: StudioConfig | null): StudioKindInfo[] =>
  KINDS.map((kind) => ({ ...kind, options: config?.kinds[kind.kind] ?? BUILT_IN_STUDIO_CONFIG.kinds[kind.kind] ?? [] }));

/** The kinds as the plugin ships them. */
export const STUDIO_KINDS: readonly StudioKindInfo[] = studioKindsFrom(null);

export const studioKindInfo = (kind: string): StudioKindInfo | undefined => STUDIO_KINDS.find((info) => info.kind === kind);

const applies = (when: StudioCondition | undefined, chosen: Chosen, language: string): boolean =>
  !when || Object.entries(when).every(([key, allowed]) => allowed.includes(key === "language" ? language : (chosen[key] ?? "")));

const isSent = (option: StudioOption, chosen: Chosen): boolean => applies(option.sentWhen, chosen, "");
const isShown = (option: StudioOption, chosen: Chosen): boolean => applies(option.shownWhen, chosen, "");

/**
 * The languages an item can be made in, as Gemini Notebook lists them. With a kind and its choices, the list
 * that kind takes: a Short video lacks some languages and has English variants of its own.
 */
export const languagesFor = (config: StudioConfig | null, kind?: StudioKind, chosen: Chosen = {}): StudioLanguage[] => {
  let list = [...(config?.languages ?? BUILT_IN_STUDIO_CONFIG.languages ?? [])];
  if (!kind) return list;
  for (const rule of config?.languageRules ?? BUILT_IN_STUDIO_CONFIG.languageRules ?? []) {
    if (rule.kind !== kind || !applies(rule.when, chosen, "")) continue;
    list = list.filter((language) => !rule.remove.includes(language.code));
    for (const extra of rule.add) if (!list.some((language) => language.code === extra.code)) list.push(extra);
  }
  return list;
};

// Obsidian's codes that Gemini Notebook's list writes another way.
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = { zh: "zh-CN", "zh-hans": "zh-CN", "zh-hant": "zh-TW", pt: "pt-PT", no: "nb" };

/** The code in the list that a language code means: itself, its name in the list, or its base language ("en-GB" → "en"). */
export const matchLanguage = (list: readonly StudioLanguage[], code: string): string | undefined => {
  const wanted = code.trim().toLowerCase();
  if (!wanted) return undefined;
  const find = (value: string): string | undefined => list.find((language) => language.code.toLowerCase() === value)?.code;
  const alias = Object.hasOwn(LANGUAGE_ALIASES, wanted) ? LANGUAGE_ALIASES[wanted] : undefined;
  return find(wanted) ?? (alias ? find(alias.toLowerCase()) : undefined) ?? find(wanted.split("-")[0] ?? "");
};

/** The options the dialog shows for these choices. */
export const shownOptions = (info: StudioKindInfo, chosen: Chosen): StudioOption[] => info.options.filter((option) => isSent(option, chosen) && isShown(option, chosen));

/** The values of an option that are on offer with these choices and this output language. */
export const optionValues = (option: StudioOption, chosen: Chosen, language: string): string[] => option.values.filter((value) => applies(option.valueWhen && Object.hasOwn(option.valueWhen, value) ? option.valueWhen[value] : undefined, chosen, language));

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
    if (!isSent(option, chosen)) continue;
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
      const picked = isShown(option, chosen) ? chosen[option.key] : undefined;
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
