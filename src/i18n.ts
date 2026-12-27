// Texts by key. English is complete; another locale may leave keys out and falls back to English.

import en from "./locales/en";

export type MessageKey = keyof typeof en;
type Messages = Partial<Record<MessageKey, string>>;

const locales: Record<string, Messages> = { en };
let active: Messages = en;

/** Picks the locale for Obsidian's language code ("de", "pt-BR"). */
export const setLocale = (code: string): void => {
  active = locales[code] ?? locales[code.split("-")[0] ?? ""] ?? en;
};

export const t = (key: MessageKey, values?: Record<string, string | number>): string => {
  const template: string = active[key] ?? en[key];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
};

/** Chooses key_one or key_other by count; {count} is filled in. */
export const tCount = (base: string, count: number, values?: Record<string, string | number>): string =>
  t((base + (count === 1 ? "_one" : "_other")) as MessageKey, { ...values, count });
