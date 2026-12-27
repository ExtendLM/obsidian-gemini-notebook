import type { RecentMap, SentMap } from "./sync";

/** The notebook commands act on. The account index is a string and "0" is a valid one. */
export interface SavedNotebook {
  id: string;
  title: string;
  emoji: string;
  authUserId: string;
}

export interface PluginSettings {
  /** Another MCP server, for testing. Not shown in the settings tab. */
  serverUrl?: string;
  notebook?: SavedNotebook;
  skipExported: boolean;
  includeActiveNote: boolean;
  /** Which vault note became which source, by notebook. */
  sent: SentMap;
  /** Which vault note became which note in a notebook's notes list. */
  sentNotes: SentMap;
  /** Source ids that adds returned in the last half hour (see NoteSync.addSource). */
  recent: RecentMap;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  skipExported: true,
  includeActiveNote: false,
  sent: {},
  sentNotes: {},
  recent: {},
};

export const notebookLabel = (notebook: Pick<SavedNotebook, "title" | "emoji">, untitled: string): string =>
  ((notebook.emoji ? notebook.emoji + " " : "") + (notebook.title || untitled)).trim();
