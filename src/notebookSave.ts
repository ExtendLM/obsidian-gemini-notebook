// A whole notebook as vault files, laid out like the ExtendLM extension's "Export to Obsidian":
//   <Notebook>/<Notebook>.md        properties and links to everything below
//   <Notebook>/Sources/<title>.md   full text
//   <Notebook>/Notes/<title>.md
//   <Notebook>/Studio/<title>.md    reports, quizzes, flashcards, mind maps, data tables (tables); a media
//                                   item embeds its file from Studio/attachments/
//   <Notebook>/Chat/Chat.md         the last chat; citation numbers link to the source files
// A source or note that came from this vault is not copied: the index and the chat link to its file.
//
// Saving again follows the extension's rules. A record keeps, for every file written, its path and a
// fingerprint of what was written:
// - a file that is still as written and whose item didn't change is left alone;
// - a file that is still as written and whose item changed is rewritten;
// - a file edited in Obsidian is never overwritten;
// - a file that was deleted is written again; nothing is ever deleted;
// - an item keeps its first path, so renaming it in Gemini Notebook doesn't break links in the vault.

import { normalizeMath } from "./mathText";
import type { Artifact, ChatTurn, ExportedFile, NotebookChat, NotebookNote, NotebookSource, NotebookTarget, SourceText } from "./mcp/api";
import { McpError } from "./mcp/errors";
import { mindMapToMarkdown } from "./mindMap";
import { exportedMindMap } from "./studio";
import { STUDIO_SAVE_FORMATS } from "./studioKinds";

export interface SaveInclude {
  sources: boolean;
  notes: boolean;
  /** Text Studio items: reports, quizzes, flashcards, mind maps, data tables. */
  studio: boolean;
  /** Audio, video, slide decks and infographics, as attachments. */
  media: boolean;
  /** The notebook's last chat. */
  chat: boolean;
}

export const INCLUDE_ALL: SaveInclude = { sources: true, notes: true, studio: true, media: true, chat: true };

export interface SavedFile {
  path: string;
  hash: string;
}

/** What saving a notebook wrote: its folder, and each item's file by key (role:itemId). */
export interface NotebookSaveRecord {
  folder: string;
  items: Record<string, SavedFile>;
}

/** Folder that holds the notebooks (lower case) → notebook id → what was written there. */
export type NotebookSaveRecords = Record<string, Record<string, NotebookSaveRecord>>;

/** The vault operations saving needs, so the logic runs without Obsidian in tests. */
export interface SaveVault {
  exists(path: string): boolean;
  /** A text file's content; null without a file. */
  readText(path: string): Promise<string | null>;
  /** A file's size in bytes; null without a file. */
  size(path: string): number | null;
  ensureFolder(path: string): Promise<void>;
  /** Creates the file or replaces its content. */
  writeText(path: string, text: string): Promise<void>;
  writeBinary(path: string, bytes: ArrayBuffer): Promise<void>;
}

/** What is read from the notebook; the plugin's API has all of it. */
export interface SaveReader {
  sources(target: NotebookTarget): Promise<NotebookSource[]>;
  sourceText(target: NotebookTarget, id: string): Promise<SourceText>;
  notes(target: NotebookTarget): Promise<Pick<NotebookNote, "id" | "title">[]>;
  note(target: NotebookTarget, id: string): Promise<NotebookNote>;
  artifacts(target: NotebookTarget): Promise<Artifact[]>;
  exportArtifact(target: NotebookTarget, artifactId: string, kind: string, format: string): Promise<ExportedFile>;
  lastChat(target: NotebookTarget, keep: number): Promise<NotebookChat>;
}

export interface SaveRequest {
  reader: SaveReader;
  target: NotebookTarget;
  notebook: { id: string; title: string; emoji: string };
  /** The folder that holds the notebooks' folders; "" is the vault's top folder. */
  baseFolder: string;
  include: SaveInclude;
  /** What earlier saves wrote; updated in place as files are written, so a save that stops loses nothing. */
  record: NotebookSaveRecord;
  /** Folders of other notebooks saved in the same place (lower case). */
  takenFolders: ReadonlySet<string>;
  vault: SaveVault;
  /** The vault file a source or note came from, when it is still there. */
  vaultFileOf: (itemId: string) => string | undefined;
  /** Headings of the index note; the chat's is also the chat note's title. */
  labels: { sources: string; notes: string; studio: string; chat: string };
  /** Whether a failure would fail every remaining item too (signed out, browser gone): the save stops. */
  fatal: (error: unknown) => boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface SaveReport {
  folder: string;
  /** The index note's path. */
  index: string;
  /** New files. */
  written: number;
  /** Files rewritten because their item changed in Gemini Notebook. */
  updated: number;
  unchanged: number;
  /** Files edited in Obsidian, left as they are. */
  keptEdited: number;
  /** Sources and notes that came from this vault: linked, not copied. */
  linked: number;
  failed: number;
}

type Role = "index" | "source" | "note" | "studio" | "media" | "chat";

interface PlannedFile {
  /** Stable across saves: role:itemId. */
  key: string;
  role: Role;
  itemId: string;
  /** Folder inside the notebook's folder ("" for the index note). */
  subfolder: string;
  name: string;
  extension: string;
  binary: boolean;
  title: string;
  kind: string;
}

export const SAVE_SUBFOLDERS = { sources: "Sources", notes: "Notes", studio: "Studio", attachments: "Studio/attachments", chat: "Chat" } as const;

/** A chat is read whole, up to this many turns. */
export const CHAT_TURNS = 2000;

// ---- names and paths: valid on Windows, macOS and Linux, and linkable in Obsidian

const MAX_NAME_LENGTH = 100;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// Path separators and Windows' forbidden characters, plus Obsidian's link characters.
const FORBIDDEN = /[\\/:*?"<>|#^[\]]/g;
// eslint-disable-next-line no-control-regex -- control characters are what this takes out of a name
const CONTROL = /[\x00-\x1f\x7f]/g;

/** A safe file or folder name for a title; the fallback when nothing usable is left. */
export const safeName = (title: string, fallback: string): string => {
  let name = title.normalize("NFC").replace(CONTROL, " ").replace(FORBIDDEN, " ").replace(/\s+/g, " ").trim();
  // Count by characters, not UTF-16 units, so an emoji isn't cut in half.
  const chars = [...name];
  if (chars.length > MAX_NAME_LENGTH) name = chars.slice(0, MAX_NAME_LENGTH).join("").trim();
  // Windows drops trailing dots and spaces; a leading dot hides the file.
  name = name.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (!name) return fallback;
  return WINDOWS_RESERVED.test(name) ? name + "_" : name;
};

const joinPath = (...parts: string[]): string => parts.filter(Boolean).join("/");

const parentOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A wikilink to a vault file, showing the label. */
export const wikilink = (path: string, label?: string): string => {
  const target = path.replace(/\.md$/i, "");
  const text = label?.replace(/[[\]|]/g, " ").replace(/\s+/g, " ").trim();
  return text ? "[[" + target + "|" + text + "]]" : "[[" + target + "]]";
};

/** name, then "name (2)", "name (3)", … in the folder: the first path not taken (without case, like Windows and macOS). */
const uniquePath = (folder: string, name: string, extension: string, taken: ReadonlySet<string>): string => {
  for (let n = 1; ; n++) {
    const path = joinPath(folder, (n === 1 ? name : name + " (" + n + ")") + "." + extension);
    if (!taken.has(path.toLowerCase())) return path;
  }
};

// ---- properties

type PropertyValue = string | undefined;

/** The properties block, in this order; empty values are left out. Strings are JSON-quoted, which is valid YAML. */
const frontmatter = (properties: Record<string, PropertyValue>): string => {
  const lines = Object.entries(properties)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => key + ": " + JSON.stringify(value));
  return lines.length > 0 ? "---\n" + lines.join("\n") + "\n---\n" : "";
};

/** A note: its properties, the title as a heading unless the text brings its own, then the text. */
const document = (properties: Record<string, PropertyValue>, title: string, body: string): string => {
  const text = body.trim();
  const heading = /^#\s/.test(text) ? "" : "# " + title.replace(/\r?\n/g, " ").trim() + "\n";
  return frontmatter(properties) + heading + (text ? (heading ? "\n" : "") + text + "\n" : "");
};

/** A source or a note of a notebook as a vault note; with a link to the notebook's index note when it has one. */
export const itemDocument = (item: { id: string; kind: "source" | "note"; title: string; content: string; url?: string }, notebookLink?: string): string =>
  document({ type: item.kind === "note" ? "notebooklm-note" : "notebooklm-source", notebooklm_id: item.id, notebook: notebookLink, source_url: item.url }, item.title, item.content);

// ---- the rules for saving again

export type WriteDecision = "write" | "update" | "unchanged" | "kept_edited";

/**
 * The decision for one file. "current" is the fingerprint of the file in the vault now (null: no file),
 * "next" that of what this save would write.
 */
export const decideWrite = (previous: SavedFile | undefined, current: string | null, next: string): WriteDecision => {
  if (!previous || current === null) return "write";
  if (current !== previous.hash) return "kept_edited";
  return next === previous.hash ? "unchanged" : "update";
};

export const textFingerprint = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

/** A media file's fingerprint is its size: media isn't edited in Obsidian, and hashing a video costs memory. */
const binaryFingerprint = (bytes: number): string => "size:" + bytes;

// ---- contents

/** A data table's CSV as a Markdown table. */
export const csvToTable = (csv: string): string => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted) {
      if (char === '"' && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell || row.length > 0) rows.push([...row, cell]);
  const filled = rows.filter((cells) => cells.some((value) => value.trim()));
  if (filled.length === 0) return "";
  const width = Math.max(...filled.map((cells) => cells.length));
  const line = (cells: string[]): string =>
    "| " + Array.from({ length: width }, (_, index) => (cells[index] ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim()).join(" | ") + " |";
  return [line(filled[0]), "| " + Array.from({ length: width }, () => "---").join(" | ") + " |", ...filled.slice(1).map(line)].join("\n");
};

const CITATION_GROUP = /\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;
// Fenced code, inline code, display and inline math: "[1]" in a formula is not a citation.
const PROTECTED = /(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]+?\$\$|\$(?!\s)(?:[^$\n\\]|\\.)+?(?<!\s)\$)/;

/**
 * An answer with each citation number linked to its source's file: "[1, 3]" becomes "([[…|1]], [[…|3]])".
 * Numbers whose source has no file stay as they are.
 */
export const linkCitations = (answer: string, sources: ReadonlyMap<number, string>, pathOfSource: (sourceId: string) => string | undefined): string => {
  const link = (match: string, group: string): string => {
    const parts = group.split(",").map((value) => {
      const number = Number(value.trim());
      const sourceId = sources.get(number);
      const path = sourceId ? pathOfSource(sourceId) : undefined;
      return path ? wikilink(path, String(number)) : String(number);
    });
    return parts.some((part) => part.startsWith("[[")) ? "(" + parts.join(", ") + ")" : match;
  };
  // Odd segments are code or math.
  return answer
    .split(PROTECTED)
    .map((segment, index) => (index % 2 === 1 ? segment : segment.replace(CITATION_GROUP, link)))
    .join("");
};

const chatText = (turns: readonly ChatTurn[], pathOfSource: (sourceId: string) => string | undefined): string =>
  turns
    .map((turn) => {
      const cited = new Map<number, string>();
      for (const citation of turn.citations) {
        const sourceId = citation.sourceIds[0];
        if (sourceId && !cited.has(citation.number)) cited.set(citation.number, sourceId);
      }
      const question = turn.question.trim();
      const asked = question ? "> [!question]\n" + question.split(/\r?\n/).map((line) => "> " + line).join("\n") : "";
      return [asked, linkCitations(normalizeMath(turn.text.trim()), cited, pathOfSource)].filter(Boolean).join("\n\n");
    })
    .join("\n\n---\n\n");

const kindType = (kind: string): string => "notebooklm-" + (kind.replace(/_/g, "-") || "studio");

/** Saves the notebook's chosen parts into its folder and returns what happened. */
export const saveNotebook = async (request: SaveRequest): Promise<SaveReport> => {
  const { reader, target, notebook, include, vault, record } = request;
  const stopIfAsked = (): void => {
    if (request.signal?.aborted) throw new McpError("cancelled", "The save was stopped");
  };

  // What the notebook holds.
  const sources = (await reader.sources(target)).filter((source) => source.kind === "source");
  stopIfAsked();
  const notes = include.notes ? await reader.notes(target) : [];
  const artifacts = include.studio || include.media ? (await reader.artifacts(target)).filter((artifact) => artifact.lifecycle === "ready" && STUDIO_SAVE_FORMATS[artifact.kind]) : [];
  const chat = include.chat ? await reader.lastChat(target, CHAT_TURNS) : { turns: [] };
  stopIfAsked();

  // Which files it becomes. What came from this vault is linked instead.
  const planned: PlannedFile[] = [];
  const linked: { role: "source" | "note"; path: string; title: string }[] = [];
  const add = (role: Role, itemId: string, subfolder: string, title: string, fallback: string, kind = "", extension = "md", binary = false): void => {
    planned.push({ key: role + ":" + itemId, role, itemId, subfolder, name: safeName(title, fallback), extension, binary, title: title.trim() || fallback, kind });
  };
  if (include.sources) {
    for (const source of sources) {
      const own = request.vaultFileOf(source.id);
      if (own) linked.push({ role: "source", path: own, title: source.title });
      else if (source.ready) add("source", source.id, SAVE_SUBFOLDERS.sources, source.title, "Source");
    }
  }
  for (const note of notes) {
    const own = request.vaultFileOf(note.id);
    if (own) linked.push({ role: "note", path: own, title: note.title });
    else add("note", note.id, SAVE_SUBFOLDERS.notes, note.title, "Note");
  }
  for (const artifact of artifacts) {
    const format = STUDIO_SAVE_FORMATS[artifact.kind];
    if (format.text) {
      if (include.studio) add("studio", artifact.id, SAVE_SUBFOLDERS.studio, artifact.title, "Studio item", artifact.kind);
    } else if (include.media) {
      add("media", artifact.id, SAVE_SUBFOLDERS.attachments, artifact.title, "Media", artifact.kind, format.extension, true);
      add("studio", artifact.id, SAVE_SUBFOLDERS.studio, artifact.title, "Studio item", artifact.kind);
    }
  }
  if (chat.turns.length > 0) add("chat", "", SAVE_SUBFOLDERS.chat, "Chat", "Chat");
  add("index", "", "", notebook.title, "Notebook");

  // The notebook keeps the folder it was first saved to; a new one gets a name no other notebook has here.
  if (!record.folder) {
    const base = safeName(notebook.title, "Notebook");
    for (let n = 1; !record.folder; n++) {
      const folder = joinPath(request.baseFolder, n === 1 ? base : base + " (" + n + ")");
      if (!request.takenFolders.has(folder.toLowerCase())) record.folder = folder;
    }
  }

  // An item keeps the path it was first written to; a new one gets a free name that no file in the vault
  // has, so a file someone made there is never overwritten.
  const taken = new Set(Object.values(record.items).map((item) => item.path.toLowerCase()));
  const paths = new Map<string, string>();
  const fresh = new Set<string>();
  for (const file of planned) {
    const previous = record.items[file.key];
    if (previous) {
      paths.set(file.key, previous.path);
      continue;
    }
    const folder = joinPath(record.folder, file.subfolder);
    let path = uniquePath(folder, file.name, file.extension, taken);
    while (vault.exists(path)) {
      taken.add(path.toLowerCase());
      path = uniquePath(folder, file.name, file.extension, taken);
    }
    taken.add(path.toLowerCase());
    paths.set(file.key, path);
    fresh.add(file.key);
  }
  const pathOf = (key: string): string => paths.get(key) ?? "";
  const indexPath = pathOf("index:");
  const report: SaveReport = { folder: record.folder, index: indexPath, written: 0, updated: 0, unchanged: 0, keptEdited: 0, linked: linked.length, failed: 0 };
  const notebookLink = wikilink(indexPath, notebook.title || "Notebook");

  const fingerprintAt = async (path: string, binary: boolean): Promise<string | null> => {
    if (binary) {
      const size = vault.size(path);
      return size === null ? null : binaryFingerprint(size);
    }
    const text = await vault.readText(path);
    return text === null ? null : textFingerprint(text);
  };

  const settle = async (file: PlannedFile, content: string | ArrayBuffer): Promise<void> => {
    const path = pathOf(file.key);
    const next = typeof content === "string" ? await textFingerprint(content) : binaryFingerprint(content.byteLength);
    const decision = decideWrite(record.items[file.key], fresh.has(file.key) ? null : await fingerprintAt(path, file.binary), next);
    if (decision === "unchanged") report.unchanged++;
    else if (decision === "kept_edited") report.keptEdited++;
    else {
      const folder = parentOf(path);
      if (folder) await vault.ensureFolder(folder);
      if (typeof content === "string") await vault.writeText(path, content);
      else await vault.writeBinary(path, content);
      record.items[file.key] = { path, hash: next };
      if (decision === "update") report.updated++;
      else report.written++;
    }
  };

  // A link only leads to a file that was written, now or before.
  const written = (key: string): boolean => record.items[key] !== undefined;
  const pathOfSource = (sourceId: string): string | undefined => request.vaultFileOf(sourceId) ?? (written("source:" + sourceId) ? pathOf("source:" + sourceId) : undefined);

  const contentOf = async (file: PlannedFile): Promise<string | ArrayBuffer | null> => {
    if (file.role === "source") {
      const source = await reader.sourceText(target, file.itemId);
      return itemDocument({ id: file.itemId, kind: "source", title: source.title || file.title, content: source.content, url: source.url }, notebookLink);
    }
    if (file.role === "note") {
      const note = await reader.note(target, file.itemId);
      return itemDocument({ id: file.itemId, kind: "note", title: note.title || file.title, content: note.content }, notebookLink);
    }
    if (file.role === "media") {
      // A media file that is still there as saved is not downloaded again: it does not change.
      const previous = record.items[file.key];
      if (previous && (await fingerprintAt(previous.path, true)) === previous.hash) return null;
      return (await reader.exportArtifact(target, file.itemId, file.kind, STUDIO_SAVE_FORMATS[file.kind].format)).bytes;
    }
    if (file.role === "studio") {
      const properties = { type: kindType(file.kind), notebooklm_id: file.itemId, notebook: notebookLink };
      const format = STUDIO_SAVE_FORMATS[file.kind];
      if (!format.text) return written("media:" + file.itemId) ? document(properties, file.title, "![[" + pathOf("media:" + file.itemId) + "]]") : null;
      const exported = await reader.exportArtifact(target, file.itemId, file.kind, format.format);
      const text = file.kind === "mind_map" ? mindMapToMarkdown(exportedMindMap(exported.bytes)) : new TextDecoder().decode(exported.bytes);
      return document(properties, file.title, format.format === "csv" ? csvToTable(text) : text);
    }
    if (file.role === "chat") {
      return document({ type: "notebooklm-chat", notebook: notebookLink }, request.labels.chat + ": " + (notebook.title || file.name), chatText(chat.turns, pathOfSource));
    }
    // The index links to everything written, by part.
    const section = (heading: string, role: Role): string => {
      const lines = [
        ...planned.filter((item) => item.role === role && written(item.key)).map((item) => "- " + wikilink(pathOf(item.key), role === "chat" ? request.labels.chat : item.title)),
        ...linked.filter((item) => item.role === role).map((item) => "- " + wikilink(item.path, item.title)),
      ];
      return lines.length > 0 ? "## " + heading + "\n\n" + lines.join("\n") : "";
    };
    return document(
      { type: "notebooklm-notebook", notebooklm_id: notebook.id, notebooklm_url: "https://notebooklm.google.com/notebook/" + notebook.id, emoji: notebook.emoji || undefined },
      (notebook.emoji ? notebook.emoji + " " : "") + (notebook.title || "Notebook"),
      [section(request.labels.sources, "source"), section(request.labels.notes, "note"), section(request.labels.studio, "studio"), section(request.labels.chat, "chat")].filter(Boolean).join("\n\n"),
    );
  };

  // In this order a note about a media file comes after the file, and the index after everything.
  let done = 0;
  for (const file of planned) {
    stopIfAsked();
    try {
      const content = await contentOf(file);
      if (content === null) {
        // A media file that needs no download; the note of a media file that could not be saved is left out.
        if (file.role === "media") report.unchanged++;
      } else await settle(file, content);
    } catch (error) {
      if (request.fatal(error)) throw error;
      report.failed++;
    }
    request.onProgress?.(++done, planned.length);
  }
  return report;
};
