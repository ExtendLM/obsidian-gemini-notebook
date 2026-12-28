// Reads the Studio config from ExtendLM's website and decides what to keep of it. One small file is asked for,
// nothing is sent with the request, and what comes back is data that is checked before use (studioConfig.ts).

import { MCP_SERVER_URL, STUDIO_CONFIG_URL } from "./config";
import type { HttpSend } from "./mcp/http";
import { jsonOrNothing, parseStudioConfig, type StudioConfig } from "./studioConfig";

export const STUDIO_CONFIG_PATH = "/ext/obsidian-studio.json";
/** A config is a few kilobytes; anything much larger is not one. */
export const STUDIO_CONFIG_MAX_CHARS = 200_000;
/** How long a read counts, and how soon an address that could not be reached is asked again. */
export const STUDIO_CONFIG_FRESH_MS = 12 * 60 * 60 * 1000;
export const STUDIO_CONFIG_RETRY_MS = 60 * 60 * 1000;

/** What the plugin keeps between starts. */
export interface SavedStudioConfig {
  /** Where it was read: a config from another address is not used. */
  url: string;
  /** When the address was last asked. */
  checkedAt: number;
  /** Whether it answered then. */
  reached: boolean;
  /** The file as it was read; it is checked again each time it is loaded. Absent: the address has no config. */
  data?: unknown;
}

export type StudioConfigRead = { outcome: "config"; data: unknown; config: StudioConfig } | { outcome: "none" } | { outcome: "unreachable" };

/** ExtendLM's website for the usual server; a test server answers for itself, so tests never ask the website. */
export const studioConfigUrl = (serverUrl: string): string => (serverUrl === MCP_SERVER_URL ? STUDIO_CONFIG_URL : new URL(STUDIO_CONFIG_PATH, serverUrl).toString());

/**
 * Asks the address once. "none": it answered and has no config for this plugin (no such file, the website's
 * own page, another schema version). "unreachable": no answer that says anything about the file.
 */
export const readStudioConfig = async (http: HttpSend, url: string): Promise<StudioConfigRead> => {
  let status: number;
  let text: string;
  try {
    ({ status, text } = await http({ url, method: "GET", headers: { Accept: "application/json" } }));
  } catch {
    return { outcome: "unreachable" };
  }
  if (status === 403 || status === 404 || status === 410) return { outcome: "none" };
  if (status !== 200) return { outcome: "unreachable" };
  if (text.length > STUDIO_CONFIG_MAX_CHARS) return { outcome: "none" };
  const data = jsonOrNothing(text);
  const config = parseStudioConfig(data);
  return config ? { outcome: "config", data, config } : { outcome: "none" };
};

/** Whether the address is to be asked now. */
export const isStudioConfigDue = (saved: SavedStudioConfig | undefined, url: string, now: number): boolean => {
  if (!saved || saved.url !== url || typeof saved.checkedAt !== "number" || saved.checkedAt > now) return true;
  return now - saved.checkedAt >= (saved.reached ? STUDIO_CONFIG_FRESH_MS : STUDIO_CONFIG_RETRY_MS);
};

/**
 * What is kept after a read: a config replaces the earlier one, an address without one ends its use (the
 * built-in options are back), and when the address could not be reached the earlier one stays.
 */
export const afterStudioConfigRead = (saved: SavedStudioConfig | undefined, url: string, read: StudioConfigRead, now: number): SavedStudioConfig => {
  if (read.outcome === "config") return { url, checkedAt: now, reached: true, data: read.data };
  if (read.outcome === "none") return { url, checkedAt: now, reached: true };
  return saved?.url === url && saved.data !== undefined ? { url, checkedAt: now, reached: false, data: saved.data } : { url, checkedAt: now, reached: false };
};

/** The saved config for this address, checked again; null when there is none to use. */
export const savedStudioConfig = (saved: SavedStudioConfig | undefined, url: string): StudioConfig | null =>
  saved && saved.url === url && saved.data !== undefined ? parseStudioConfig(saved.data) : null;
