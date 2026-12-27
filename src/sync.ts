// Sending notes and remembering what each became in the notebook (a source, or a note), so a note that
// changed replaces what was sent before instead of adding a second copy, and a note that did not change is not
// sent again.

import { NOTE_MAX_CHARS, TEXT_SOURCE_MAX_CHARS, type ExtendLMApi, type NotebookTarget } from "./mcp/api";
import type { ToolCallOptions } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { noteToSourceText } from "./noteText";

/** What a vault note is sent as: a source the notebook answers from, or a note in its notes list. */
export type SendKind = "source" | "note";

export interface SentRecord {
  /** The source's id, or the note's in the notes map. */
  id: string;
  /** The vault note's modification time when it was sent. */
  mtime: number;
  /** Further source ids, when Gemini Notebook split an uploaded file into several sources. */
  parts?: string[];
}

/** notebook id → vault note path → what was sent. */
export type SentMap = Record<string, Record<string, SentRecord>>;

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
}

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
      const live = !items.some((item) => records[item.path])
        ? new Set<string>()
        : asNote
          ? await this.api.noteIds(target)
          : new Set((await this.api.sourceTitles(target)).keys());
      for (const [index, item] of items.entries()) {
        if (options.signal?.aborted) break;
        options.onProgress?.(index + 1, items.length, item.title);
        const known = records[item.path];
        const existing = known && live.has(known.id) ? known : undefined;
        if (existing && !options.force && existing.mtime >= item.mtime) {
          report.unchanged++;
          report.ids[item.path] = existing.id;
          continue;
        }
        try {
          const outcome = asNote ? await this.putNote(target, existing, item, call) : await this.putSource(target, existing, item, call);
          records[item.path] = outcome.parts.length > 0 ? { id: outcome.id, mtime: item.mtime, parts: outcome.parts } : { id: outcome.id, mtime: item.mtime };
          report.ids[item.path] = outcome.id;
          report[outcome.change]++;
          await this.persist();
        } catch (error) {
          if (stopsSending(error)) throw error;
          report.failed.push({ title: item.title, error });
        }
      }
    } catch (error) {
      if (!stopsSending(error)) throw error;
      report.stoppedBy = error;
    }
    return report;
  }

  private async putSource(target: NotebookTarget, existing: SentRecord | undefined, item: NoteItem, call: ToolCallOptions): Promise<Outcome> {
    let id: string;
    let parts: string[] = [];
    if (item.file) {
      const added = await this.api.addFileSource(target, item.file.name, await item.file.read(), call);
      id = added.sourceId;
      parts = added.partIds;
    } else {
      id = await this.addSource(target, item.title, noteToSourceText(item.path, await item.read()), call);
    }
    // The answer can be the copy that is already there (the text did not really change): nothing to delete then.
    if (existing?.id === id) return { id, parts: existing.parts ?? [], change: "unchanged" };
    // The old copy goes only after the new one is in, so a failure never loses the source.
    for (const old of existing ? [existing.id, ...(existing.parts ?? [])] : []) await this.api.deleteSource(target, old).catch(() => undefined);
    return { id, parts, change: existing ? "updated" : "added" };
  }

  /** A note is updated in place, so it keeps its id and its place in the notebook. */
  private async putNote(target: NotebookTarget, existing: SentRecord | undefined, item: NoteItem, call: ToolCallOptions): Promise<Outcome> {
    // Only text can be a note; a PDF or a picture has to go in as a source.
    if (item.file) throw new McpError("tool", "note_needs_text", { code: "note_needs_text" });
    const text = noteToSourceText(item.path, await item.read());
    if (text.length > NOTE_MAX_CHARS) throw new McpError("tool", "note_too_long", { code: "note_too_long" });
    if (existing) {
      try {
        return { id: await this.api.updateNote(target, existing.id, item.title, text), parts: [], change: "updated" };
      } catch (error) {
        // Deleted in the notebook a moment ago: add it anew.
        if (!hasCode(error, "note_not_found")) throw error;
      }
    }
    return { id: await this.api.createNote(target, item.title, text, call), parts: [], change: "added" };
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
