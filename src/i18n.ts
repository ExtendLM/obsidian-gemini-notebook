// Texts by key, in the language Obsidian runs in. Anything a locale lacks falls back to English.

import de from "./locales/de";
import en from "./locales/en";
import es from "./locales/es";
import fr from "./locales/fr";
import zh from "./locales/zh";

export type MessageKey = keyof typeof en;
type Messages = Partial<Record<MessageKey, string>>;

// Obsidian's language codes; a regional one ("es-419", "zh-TW") uses its base language.
const locales: Record<string, Messages> = { en, de, es, fr, zh };
let active: Messages = en;
let activeCode = "en";

/** Picks the locale for Obsidian's language code ("de", "pt-BR"). */
export const setLocale = (code: string): void => {
  active = locales[code] ?? locales[code.split("-")[0] ?? ""] ?? en;
  activeCode = code;
};

/** Obsidian's language code as it was set. */
export const localeCode = (): string => activeCode;

/** Whether the plugin has a text for this key. */
export const hasMessage = (key: string): key is MessageKey => Object.prototype.hasOwnProperty.call(en, key);

export const t = (key: MessageKey, values?: Record<string, string | number>): string => {
  const template: string = active[key] ?? en[key];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
};

/** Chooses key_one or key_other by count; {count} is filled in. */
export const tCount = (base: string, count: number, values?: Record<string, string | number>): string =>
  t((base + (count === 1 ? "_one" : "_other")) as MessageKey, { ...values, count });
