import type { StudioJob } from "./studio";
import type { RecentMap, SentMap } from "./sync";

/** The notebook commands act on. The account index is a string and "0" is a valid one. */
export interface SavedNotebook {
  id: string;
  title: string;
  emoji: string;
  authUserId: string;
}

/** One question and its answer, as kept between sessions. */
export interface SavedTurn {
  question: string;
  /** Markdown. */
  answer: string;
  citations: { number: number; title: string; quote: string; sourceIds?: string[] }[];
}

export interface SavedChat {
  conversationId?: string;
  turns: SavedTurn[];
}

export interface PluginSettings {
  /** Another MCP server, for testing. Not shown in the settings tab. */
  serverUrl?: string;
  notebook?: SavedNotebook;
  skipExported: boolean;
  includeActiveNote: boolean;
  keepChat: boolean;
  /** Language code for Studio items; empty means Obsidian's language. */
  outputLanguage: string;
  /** Vault folder for Studio files; empty means the folder of the open note. */
  studioFolder: string;
  /** Vault folder for chats saved as notes; empty asks every time, "/" is the vault's top folder. */
  chatFolder: string;
  /** Which vault note became which source, by notebook. */
  sent: SentMap;
  /** Which vault note became which note in a notebook's notes list. */
  sentNotes: SentMap;
  /** Source ids that adds returned in the last half hour (see NoteSync.addSource). */
  recent: RecentMap;
  /** notebook id → sources left out of questions and Studio items. */
  disabledSources: Record<string, string[]>;
  /** Studio items that were started here, with where they are saved. */
  jobs: StudioJob[];
  /** notebook id → the chat kept for it. */
  chats: Record<string, SavedChat>;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  skipExported: true,
  includeActiveNote: false,
  keepChat: true,
  outputLanguage: "",
  studioFolder: "",
  chatFolder: "",
  sent: {},
  sentNotes: {},
  recent: {},
  disabledSources: {},
  jobs: [],
  chats: {},
};

/** Settings as loaded from disk: saved values over the defaults, with fresh containers where nothing was saved. */
export const readSettings = (saved: Partial<PluginSettings> | null | undefined): PluginSettings => ({
  ...DEFAULT_SETTINGS,
  ...saved,
  sent: saved?.sent ?? {},
  sentNotes: saved?.sentNotes ?? {},
  recent: saved?.recent ?? {},
  disabledSources: saved?.disabledSources ?? {},
  jobs: Array.isArray(saved?.jobs) ? saved.jobs : [],
  chats: saved?.chats ?? {},
});

/** The newest turns are kept; older ones make room. */
export const MAX_SAVED_TURNS = 30;

export const notebookLabel = (notebook: Pick<SavedNotebook, "title" | "emoji">, untitled: string): string =>
  ((notebook.emoji ? notebook.emoji + " " : "") + (notebook.title || untitled)).trim();
