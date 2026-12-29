import { INCLUDE_ALL, type NotebookSaveRecords, type SaveInclude } from "./notebookSave";
import type { StudioJob } from "./studio";
import type { SavedStudioConfig } from "./studioConfigLoader";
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
  /** The Google account chosen at the top of the sidebar: its number in the browser, "0" included. */
  accountId?: string;
  /** Account number → the notebook that was in use there, so switching back returns to it. */
  lastNotebooks: Record<string, SavedNotebook>;
  skipExported: boolean;
  includeActiveNote: boolean;
  keepChat: boolean;
  /** The language the Generate dialog used last; empty means Obsidian's language. It has no row in the settings tab. */
  outputLanguage: string;
  /** Vault folder for Studio files; empty means the folder of the open note. */
  studioFolder: string;
  /** Vault folder for chats saved as notes; empty asks every time, "/" is the vault's top folder. */
  chatFolder: string;
  /** Vault folder for sources saved as notes; empty asks every time, "/" is the vault's top folder. */
  sourceFolder: string;
  /** Vault folder that holds the notebooks saved whole, each in a folder of its own; empty is the vault's top folder. */
  notebookFolder: string;
  /** Which parts a saved notebook has, as chosen last. */
  notebookInclude: SaveInclude;
  /** What saving notebooks wrote, by folder, so saving again follows the items and leaves edited files alone. */
  notebookSaves: NotebookSaveRecords;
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
  /** The Generate dialog's options as last read from ExtendLM's website. */
  studioConfig?: SavedStudioConfig;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  skipExported: true,
  includeActiveNote: false,
  keepChat: true,
  outputLanguage: "",
  studioFolder: "",
  chatFolder: "",
  sourceFolder: "",
  notebookFolder: "Gemini Notebook",
  notebookInclude: INCLUDE_ALL,
  notebookSaves: {},
  sent: {},
  sentNotes: {},
  recent: {},
  disabledSources: {},
  jobs: [],
  chats: {},
  lastNotebooks: {},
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
  lastNotebooks: saved?.lastNotebooks ?? {},
  notebookInclude: { ...INCLUDE_ALL, ...saved?.notebookInclude },
  notebookSaves: saved?.notebookSaves ?? {},
});

/** The newest turns are kept; older ones make room. */
export const MAX_SAVED_TURNS = 30;

export const notebookLabel = (notebook: Pick<SavedNotebook, "title" | "emoji">, untitled: string): string =>
  ((notebook.emoji ? notebook.emoji + " " : "") + (notebook.title || untitled)).trim();
