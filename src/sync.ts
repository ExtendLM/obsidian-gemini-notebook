// Sending notes and remembering what each became in the notebook (a source, or a note), so a note that
// changed replaces what was sent before instead of adding a second copy, and a note that did not change is not
// sent again.

import { NOTE_MAX_CHARS, TEXT_SOURCE_MAX_CHARS, type ExtendLMApi, type NotebookTarget } from "./mcp/api";
import type { ToolCallOptions } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { noteToNotebookText, noteToSourceText } from "./noteText";

/** What a vault note is sent as: a source the notebook answers from, or a note in its notes list. */
export type SendKind = "source" | "note";

export interface SentRecord {
  /** The source's id, or the note's in the notes map. */
  id: string;
  /** The vault note's modification time when it was sent. */
  mtime: number;
  /** Further source ids, when Gemini Notebook split an uploaded file into several sources. */
  parts?: string[];
  /** Digest of the text actually sent, so a save that only changes comments needs no replacement. */
  textHash?: string;
  /** Native notebook notes also remember the original Markdown, including private comments and links. */
  localHash?: string;
  /** First source id for this link, retained across source replacements for saved chat citations. */
  citationId?: string;
}

/** notebook id → vault note path → what was sent. */
export type SentMap = Record<string, Record<string, SentRecord>>;

/** Source titles are not unique. A citation may point to any part of a split upload or to a native note. */
export const linkedPath = (records: SentMap, notebookId: string, id: string): string | undefined =>
  Object.entries(records[notebookId] ?? {}).find(([, record]) => record.id === id || record.citationId === id || record.parts?.includes(id))?.[0];

export const citationId = (sources: SentMap, notebookId: string, id: string): string => {
  const path = linkedPath(sources, notebookId, id);
  const record = path ? sources[notebookId][path] : undefined;
  return record?.citationId ?? record?.id ?? id;
};

/** notebook id → source id → when an add last returned it (Unix milliseconds). */
export type RecentMap = Record<string, Record<string, number>>;

/** The extension remembers an added text for a while (see addSource); ids are kept longer than its longest window. */
const RECENT_KEEP_MS = 30 * 60_000;
const REPEATED_ANSWER_RETRIES = 3;

export interface NoteItem {
  path: string;
  title: string;
  mtime: number;
  read(): Promise<string>;
  /** Set for a file that is not a note (a PDF, an image, a recording): it is uploaded as it is, as a source. */
  file?: { name: string; read(): Promise<ArrayBuffer> };
}

export interface SendReport {
  added: number;
  updated: number;
  unchanged: number;
  failed: { title: string; error: unknown }[];
  /** Set when sending stopped early for a reason that would fail every remaining note. */
  stoppedBy?: McpError;
  ids: Record<string, string>;
}

export interface SendOptions {
  /** Sources unless told otherwise. */
  kind?: SendKind;
  /** Send again even when the note did not change. */
  force?: boolean;
  /** Called before any writes for a batch or a replacement. Keys are live source ids, values are their titles. */
  confirmSend?: (replacements: ReadonlyMap<string, string>) => Promise<boolean>;
  /** A question cannot continue if any attachment failed. */
  stopOnFailure?: boolean;
  signal?: AbortSignal;
  onProgress?: (index: number, total: number, title: string) => void;
}

const STOPPING_TOOL_CODES = new Set([
  "extension_disconnected",
  "bridge_unavailable",
  "tools_unavailable",
  "extension_update_required",
  "mcp_disabled",
  "notebooklm_auth_required",
  "notebook_user_not_found",
  "notebook_not_found",
]);

/** A failure that the next note would hit as well. */
const stopsSending = (error: unknown): error is McpError =>
  isMcpError(error) && (error.kind !== "tool" || STOPPING_TOOL_CODES.has(error.detail.code ?? ""));

const hasCode = (error: unknown, code: string): boolean => isMcpError(error) && error.detail.code === code;

interface Outcome {
  id: string;
  parts: string[];
  change: "added" | "updated" | "unchanged";
  textHash?: string;
  localHash?: string;
}

interface SourceText {
  text: string;
  textHash: string;
}

interface PlannedItem {
  item: NoteItem;
  existing?: SentRecord;
  unchanged: boolean;
  prepared?: SourceText;
  replaceIds: string[];
}

export const textDigest = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
};

const readSource = async (item: NoteItem): Promise<SourceText> => {
  const text = noteToSourceText(item.path, await item.read());
  return { text, textHash: await textDigest(text) };
};

/** Check only the text of notes that might replace a source. Reuse that text after confirmation. */
const planItem = async (item: NoteItem, known: SentRecord | undefined, live: ReadonlySet<string> | ReadonlyMap<string, string>, options: SendOptions): Promise<PlannedItem> => {
  const existing = known && live.has(known.id) ? known : undefined;
  const plan: PlannedItem = { item, existing, unchanged: false, replaceIds: [] };
  if (!existing) return plan;
  plan.unchanged = !options.force && existing.mtime >= item.mtime;
  if (options.kind === "note" || plan.unchanged) return plan;
  if (!item.file && existing.textHash && !options.force) {
    plan.prepared = await readSource(item);
    plan.unchanged = plan.prepared.textHash === existing.textHash;
  }
  if (!plan.unchanged) plan.replaceIds = [existing.id, ...(existing.parts ?? [])].filter((id) => live.has(id));
  return plan;
};

const fileName = (title: string): string => (title.replace(/[/\\]/g, " ").slice(0, 200).trim() || "Note") + ".md";

export class NoteSync {
  constructor(
    private readonly api: ExtendLMApi,
    private readonly sentSources: SentMap,
    private readonly sentNotes: SentMap,
    private readonly recent: RecentMap,
    private readonly persist: () => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  async send(target: NotebookTarget, items: NoteItem[], options: SendOptions = {}): Promise<SendReport> {
    const asNote = options.kind === "note";
    const report: SendReport = { added: 0, updated: 0, unchanged: 0, failed: [], ids: {} };
    const records = ((asNote ? this.sentNotes : this.sentSources)[target.notebookId] ??= {});
    const call: ToolCallOptions = { signal: options.signal };
    try {
      // What was removed in Gemini Notebook since it was sent counts as not sent.
      const hasRecords = items.some((item) => records[item.path]);
      const titles = hasRecords && !asNote ? await this.api.sourceTitles(target) : new Map<string, string>();
      const live = hasRecords && asNote ? await this.api.noteIds(target) : titles;
      // Snapshot the exact sources the user is approving, including split uploads. A cancellation must
      // also leave new files earlier in the batch untouched.
      const replacements = new Map<string, string>();
      const plan: PlannedItem[] = [];
      for (const item of items) {
        if (options.signal?.aborted) return report;
        try {
          const entry = await planItem(item, records[item.path], live, options);
          for (const id of entry.replaceIds) replacements.set(id, titles.get(id) || item.title);
          plan.push(entry);
        } catch (error) {
          report.failed.push({ title: item.title, error });
          if (options.stopOnFailure) return report;
        }
      }
      if (!plan.length || options.signal?.aborted) return report;
      if (replacements.size > 0 || (items.length > 1 && options.confirmSend)) {
        if (!(await options.confirmSend?.(replacements))) throw new McpError("cancelled", "Send cancelled");
      }
      for (const [index, entry] of plan.entries()) {
        if (options.signal?.aborted) break;
        const { item, existing, unchanged } = entry;
        options.onProgress?.(index + 1, plan.length, item.title);
        if (existing && unchanged) {
          if (existing.mtime < item.mtime) {
            existing.mtime = item.mtime;
            await this.persist();
          }
          report.unchanged++;
          report.ids[item.path] = existing.id;
          continue;
        }
        try {
          const outcome = asNote ? await this.putNote(target, existing, item, call) : await this.putSource(target, entry, call);
          const record: SentRecord = { id: outcome.id, mtime: item.mtime };
          if (!asNote && existing) record.citationId = existing.citationId ?? existing.id;
          if (outcome.parts.length) record.parts = outcome.parts;
          if (outcome.textHash) record.textHash = outcome.textHash;
          if (outcome.localHash) record.localHash = outcome.localHash;
          records[item.path] = record;
          report.ids[item.path] = outcome.id;
          report[outcome.change]++;
          await this.persist();
        } catch (error) {
          if (stopsSending(error)) throw error;
          report.failed.push({ title: item.title, error });
          if (options.stopOnFailure) break;
        }
      }
    } catch (error) {
      if (!stopsSending(error) || error.kind === "cancelled") throw error;
      report.stoppedBy = error;
    }
    return report;
  }

  private async putSource(target: NotebookTarget, entry: PlannedItem, call: ToolCallOptions): Promise<Outcome> {
    const { item, existing, prepared, replaceIds } = entry;
    let id: string;
    let parts: string[] = [];
    let textHash: string | undefined;
    if (item.file) {
      const added = await this.api.addFileSource(target, item.file.name, await item.file.read(), call);
      id = added.sourceId;
      parts = added.partIds;
    } else {
      const source = prepared ?? (await readSource(item));
      textHash = source.textHash;
      id = await this.addSource(target, item.title, source.text, call);
    }
    // The answer can be the copy that is already there (the text did not really change): nothing to delete then.
    if (existing?.id === id) return { id, parts: existing.parts ?? [], change: "unchanged", textHash };
    // The old copy goes only after the new one is in, so a failure never loses the source.
    for (const old of replaceIds) {
      if (old !== id && !parts.includes(old)) await this.api.deleteSource(target, old).catch(() => undefined);
    }
    return { id, parts, change: existing ? "updated" : "added", textHash };
  }

  /** A note is updated in place, so it keeps its id and its place in the notebook. */
  private async putNote(target: NotebookTarget, existing: SentRecord | undefined, item: NoteItem, call: ToolCallOptions): Promise<Outcome> {
    // Only text can be a note; a PDF or a picture has to go in as a source.
    if (item.file) throw new McpError("tool", "note_needs_text", { code: "note_needs_text" });
    const local = await item.read();
    const text = noteToNotebookText(local);
    if (text.length > NOTE_MAX_CHARS) throw new McpError("tool", "note_too_long", { code: "note_too_long" });
    const hashes = { localHash: await textDigest(local), textHash: await textDigest(text) };
    if (existing) {
      try {
        const remote = await this.api.note(target, existing.id);
        if (remote.content === text || remote.content === local) {
          return { id: existing.id, parts: [], change: "unchanged", ...hashes, textHash: await textDigest(remote.content) };
        }
        // The one-way command must not silently overwrite an edit made in the browser.
        if (existing.textHash !== await textDigest(remote.content)) throw new McpError("tool", "note_conflict", { code: "note_conflict" });
        return { id: await this.api.updateNote(target, existing.id, remote.title || item.title, text), parts: [], change: "updated", ...hashes };
      } catch (error) {
        // Deleted in the notebook a moment ago: add it anew.
        if (!hasCode(error, "note_not_found")) throw error;
      }
    }
    return { id: await this.api.createNote(target, item.title, text, call), parts: [], change: "added", ...hashes };
  }

  /**
   * Adds text as a source and returns the id of a source that really is in the notebook.
   *
   * For a while (20 minutes before extension 3.0.5, one minute from then on) the ExtendLM extension answers a
   * repeated title and text from memory, with the id it gave the first time, and adds nothing, even when that
   * source has been deleted since. So an id this plugin was given before is checked against the notebook:
   * still there means that copy stands; gone means nothing was added, and the text is sent again with a line
   * break more, which the extension treats as new text.
   */
  async addSource(target: NotebookTarget, title: string, text: string, call: ToolCallOptions = {}): Promise<string> {
    const recent = this.recentIds(target.notebookId);
    if (text.length > TEXT_SOURCE_MAX_CHARS) {
      const added = await this.api.addFileSource(target, fileName(title), new TextEncoder().encode(text).buffer, call);
      recent[added.sourceId] = this.now();
      return added.sourceId;
    }
    let body = text;
    for (let attempt = 0; attempt < REPEATED_ANSWER_RETRIES; attempt++) {
      const added = await this.api.addTextSource(target, title, body, call);
      if (!added.sourceId) throw new McpError("protocol", "The tool returned no source");
      const givenBefore = recent[added.sourceId] !== undefined;
      recent[added.sourceId] = this.now();
      if (!givenBefore) return added.sourceId;
      if ((await this.api.sourceTitles(target)).has(added.sourceId)) return added.sourceId;
      body += "\n";
    }
    throw new McpError("tool", "source_upload_failed", { code: "source_upload_failed" });
  }

  /** The ids this notebook's adds returned lately, without those older than the extension can remember. */
  private recentIds(notebookId: string): Record<string, number> {
    const recent = (this.recent[notebookId] ??= {});
    const oldest = this.now() - RECENT_KEEP_MS;
    for (const [id, at] of Object.entries(recent)) if (at < oldest) delete recent[id];
    return recent;
  }

  /** Keeps the records when a vault note is renamed or moved. */
  renamed(oldPath: string, newPath: string): boolean {
    let changed = false;
    for (const records of [...Object.values(this.sentSources), ...Object.values(this.sentNotes)]) {
      const record = records[oldPath];
      if (!record) continue;
      records[newPath] = record;
      delete records[oldPath];
      changed = true;
    }
    return changed;
  }

  deleted(path: string): boolean {
    let changed = false;
    for (const records of [...Object.values(this.sentSources), ...Object.values(this.sentNotes)]) {
      if (!records[path]) continue;
      delete records[path];
      changed = true;
    }
    return changed;
  }
}
