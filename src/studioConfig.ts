// The options of the Generate dialog as data. The plugin ships a copy (studio.json) and reads a newer one
// from extendlm.com when there is one, so a change in Gemini Notebook's own dialogs reaches installed plugins
// without a release. Only the options of the kinds the plugin knows can change this way: what a kind is, the
// tool that makes it and how it is saved stay in the plugin's code.
//
// The file is checked strictly before any of it is used: option keys become arguments of a tool call, so the
// arguments the plugin fills in itself cannot be named, and nothing but short identifiers gets through.

export type StudioKind = "audio" | "video" | "report" | "quiz" | "flashcards" | "mind_map" | "slide_deck" | "infographic";

export const STUDIO_KIND_NAMES: readonly StudioKind[] = ["audio", "video", "report", "quiz", "flashcards", "mind_map", "slide_deck", "infographic"];

/** Choices that have to be made for something to apply: an option's key, or "language", with the values that count. */
export type StudioCondition = Readonly<Record<string, readonly string[]>>;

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
  /** The tool takes it as a number (minutes). */
  numeric?: boolean;
  /** The tool takes the option only with these choices; always when absent. */
  sentWhen?: StudioCondition;
  /** The dialog shows it only with these choices; an option that is sent without being shown goes at its default. */
  shownWhen?: StudioCondition;
  /** A value that is on offer only with these choices. */
  valueWhen?: Readonly<Record<string, StudioCondition>>;
}

/** A language an item can be made in, with the name Gemini Notebook shows for it. */
export interface StudioLanguage {
  code: string;
  name: string;
}

/** What a kind changes in the list of languages, with the choices it applies to: languages it lacks, and its own. */
export interface StudioLanguageRule {
  kind: StudioKind;
  when?: StudioCondition;
  remove: string[];
  add: StudioLanguage[];
}

export interface StudioConfig {
  /** The options of each kind the file names; a kind it leaves out keeps the built-in ones. */
  kinds: Partial<Record<StudioKind, StudioOption[]>>;
  /** The languages on offer, in the order shown; absent: the built-in list. */
  languages?: StudioLanguage[];
  /** Absent: the built-in rules. An empty list: no rules. */
  languageRules?: StudioLanguageRule[];
  /** Texts for options and values this plugin version has none for: language code → text key → text. */
  labels: Record<string, Record<string, string>>;
}

export const STUDIO_SCHEMA_VERSION = 1;

const ID = /^[a-z][a-z0-9_]{0,79}$/;
const VALUE = /^[a-z0-9][a-z0-9_]{0,79}$/;
const NUMBER = /^\d{1,6}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/;
const TYPES = new Set(["choice", "toggle", "several", "text"]);
// What the plugin puts into a tool call itself: an option can never be one of these.
// "constructor" is the one name of this form that every object already has.
const RESERVED = new Set(["extension_connection", "auth_user_id", "notebook_id", "source_ids", "language", "prompt", "idempotency_key", "generate_later", "constructor"]);
const MAX_OPTIONS = 16;
const MAX_VALUES = 60;
const MAX_TEXT_LENGTH = 10_000;
const MAX_LABELS = 400;
const MAX_LANGUAGES = 300;
const MAX_LANGUAGE_NAME = 60;
const MAX_LANGUAGE_RULES = 20;
/** A name is shown as it is: no control characters in it. */
const hasControl = (text: string): boolean => [...text].some((char) => (char.codePointAt(0) ?? 0) < 32 || char.codePointAt(0) === 127);
const MAX_LABEL_CHARS = 300;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (value: unknown, pattern: RegExp, max: number): string[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !pattern.test(item) || list.includes(item)) return null;
    list.push(item);
  }
  return list;
};

const condition = (value: unknown): StudioCondition | null => {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > 6) return null;
  const read: Record<string, string[]> = {};
  for (const [key, allowed] of entries) {
    const list = key === "language" ? strings(allowed, LANGUAGE, MAX_VALUES) : ID.test(key) ? strings(allowed, VALUE, MAX_VALUES) : null;
    if (!list || list.length === 0) return null;
    read[key] = list;
  }
  return read;
};

const option = (value: unknown): StudioOption | null => {
  if (!isRecord(value) || typeof value.key !== "string" || !ID.test(value.key) || RESERVED.has(value.key)) return null;
  const type = value.type === undefined ? "choice" : value.type;
  if (typeof type !== "string" || !TYPES.has(type)) return null;
  const numeric = value.numeric === true;
  if (value.numeric !== undefined && typeof value.numeric !== "boolean") return null;
  const values = strings(value.values, numeric ? NUMBER : VALUE, MAX_VALUES);
  if (!values) return null;
  if ((type === "choice" || type === "several") && values.length === 0) return null;
  if (type === "toggle" && !(values.length === 1 && (values[0] === "true" || values[0] === "false"))) return null;
  if (numeric && type !== "choice") return null;
  const read: StudioOption = { key: value.key, values };
  if (type !== "choice") read.type = type as StudioOption["type"];
  if (numeric) read.numeric = true;
  if (value.defaults !== undefined) {
    const defaults = strings(value.defaults, VALUE, MAX_VALUES);
    if (type !== "several" || !defaults || defaults.length === 0 || defaults.some((item) => !values.includes(item))) return null;
    read.defaults = defaults;
  }
  if (value.maxLength !== undefined) {
    if (type !== "text" || typeof value.maxLength !== "number" || !Number.isInteger(value.maxLength) || value.maxLength < 1 || value.maxLength > MAX_TEXT_LENGTH) return null;
    read.maxLength = value.maxLength;
  }
  for (const name of ["label", "desc"] as const) {
    const key = value[name];
    if (key === undefined) continue;
    if (typeof key !== "string" || !ID.test(key)) return null;
    read[name] = key;
  }
  for (const name of ["sentWhen", "shownWhen"] as const) {
    if (value[name] === undefined) continue;
    const when = condition(value[name]);
    if (!when) return null;
    read[name] = when;
  }
  if (value.valueWhen !== undefined) {
    if (!isRecord(value.valueWhen)) return null;
    const byValue: Record<string, StudioCondition> = {};
    for (const [item, raw] of Object.entries(value.valueWhen)) {
      const when = condition(raw);
      if (!values.includes(item) || !when) return null;
      byValue[item] = when;
    }
    read.valueWhen = byValue;
  }
  return read;
};

const options = (value: unknown): StudioOption[] | null => {
  if (!isRecord(value) || !Array.isArray(value.options) || value.options.length > MAX_OPTIONS) return null;
  const list: StudioOption[] = [];
  for (const raw of value.options) {
    const read = option(raw);
    if (!read || list.some((other) => other.key === read.key)) return null;
    list.push(read);
  }
  // A condition can only name an option of the same kind (or the language).
  const keys = new Set(list.map((item) => item.key));
  const named = (when: StudioCondition | undefined): boolean => !when || Object.keys(when).every((key) => key === "language" || keys.has(key));
  return list.every((item) => named(item.sentWhen) && named(item.shownWhen) && Object.values(item.valueWhen ?? {}).every(named)) ? list : null;
};

const languageList = (value: unknown, mayBeEmpty: boolean): StudioLanguage[] | null => {
  if (!Array.isArray(value) || value.length > MAX_LANGUAGES || (value.length === 0 && !mayBeEmpty)) return null;
  const list: StudioLanguage[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item) || typeof item.code !== "string" || !LANGUAGE.test(item.code) || typeof item.name !== "string") return null;
    const name = item.name.trim();
    if (!name || name.length > MAX_LANGUAGE_NAME || hasControl(name) || list.some((other) => other.code === item.code)) return null;
    list.push({ code: item.code, name });
  }
  return list;
};

const languageRules = (value: unknown): StudioLanguageRule[] | null => {
  if (!Array.isArray(value) || value.length > MAX_LANGUAGE_RULES) return null;
  const rules: StudioLanguageRule[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item) || typeof item.kind !== "string" || !(STUDIO_KIND_NAMES as readonly string[]).includes(item.kind)) return null;
    const when = item.when === undefined ? undefined : condition(item.when);
    const remove = item.remove === undefined ? [] : strings(item.remove, LANGUAGE, MAX_LANGUAGES);
    const add = item.add === undefined ? [] : languageList(item.add, true);
    // A rule cannot hang on the language it is about to decide.
    if (when === null || !remove || !add || (when && Object.hasOwn(when, "language"))) return null;
    rules.push({ kind: item.kind as StudioKind, ...(when ? { when } : {}), remove, add });
  }
  return rules;
};

const labels = (value: unknown): StudioConfig["labels"] => {
  const read: StudioConfig["labels"] = {};
  if (!isRecord(value)) return read;
  for (const [language, texts] of Object.entries(value).slice(0, 40)) {
    if (!LANGUAGE.test(language) || !isRecord(texts)) continue;
    const kept: Record<string, string> = {};
    for (const [key, text] of Object.entries(texts).slice(0, MAX_LABELS)) {
      if (ID.test(key) && typeof text === "string" && text.trim() && text.length <= MAX_LABEL_CHARS) kept[key] = text;
    }
    read[language] = kept;
  }
  return read;
};

/**
 * A Studio config as it was read, or null when it is not one (another schema version, the website's own page
 * instead of the file). A kind whose options are not well formed is left out, so it keeps the built-in ones.
 */
export const parseStudioConfig = (value: unknown): StudioConfig | null => {
  if (!isRecord(value) || value.schemaVersion !== STUDIO_SCHEMA_VERSION || !isRecord(value.kinds)) return null;
  const kinds: StudioConfig["kinds"] = {};
  for (const kind of STUDIO_KIND_NAMES) {
    if (value.kinds[kind] === undefined) continue;
    const read = options(value.kinds[kind]);
    if (read) kinds[kind] = read;
  }
  const config: StudioConfig = { kinds, labels: labels(value.labels) };
  // A list or rules that are not well formed are left out: the built-in ones stay in use.
  const languages = value.languages === undefined ? null : languageList(value.languages, false);
  if (languages) config.languages = languages;
  const rules = value.languageRules === undefined ? null : languageRules(value.languageRules);
  if (rules) config.languageRules = rules;
  return config;
};

/** A text as JSON, or undefined when it is not JSON at all. */
export const jsonOrNothing = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** A value's or an option's name made readable, for when no text exists for it yet: "retro_print" → "Retro print". */
export const readableId = (id: string): string => {
  const words = id.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The config's own text for a key in this language, or in English. */
export const configLabel = (config: StudioConfig | null, language: string, key: string): string | undefined => {
  if (!config) return undefined;
  for (const code of [language, language.split("-")[0] ?? "", "en"]) {
    const texts = Object.hasOwn(config.labels, code) ? config.labels[code] : undefined;
    if (texts && Object.hasOwn(texts, key)) return texts[key];
  }
  return undefined;
};
