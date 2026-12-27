// Sending notes and remembering which note became which source, so a note that changed replaces its source
// instead of adding a second one, and a note that did not change is not sent again.

import { TEXT_SOURCE_MAX_CHARS, type ExtendLMApi, type NotebookTarget } from "./mcp/api";
import type { ToolCallOptions } from "./mcp/client";
import { isMcpError, McpError } from "./mcp/errors";
import { noteToSourceText } from "./noteText";

export interface SentRecord {
  sourceId: string;
  /** The note's modification time when it was sent. */
  mtime: number;
}

/** notebook id → note path → what was sent. */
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
}

export interface SendReport {
  added: number;
  updated: number;
  unchanged: number;
  failed: { title: string; error: unknown }[];
  /** Set when sending stopped early for a reason that would fail every remaining note. */
  stoppedBy?: McpError;
  sourceIds: Record<string, string>;
}

export interface SendOptions {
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

const fileName = (title: string): string => (title.replace(/[/\\]/g, " ").slice(0, 200).trim() || "Note") + ".md";

export class NoteSync {
  constructor(
    private readonly api: ExtendLMApi,
    private readonly sent: SentMap,
    private readonly recent: RecentMap,
    private readonly persist: () => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  async send(target: NotebookTarget, items: NoteItem[], options: SendOptions = {}): Promise<SendReport> {
    const report: SendReport = { added: 0, updated: 0, unchanged: 0, failed: [], sourceIds: {} };
    const records = (this.sent[target.notebookId] ??= {});
    const call: ToolCallOptions = { signal: options.signal };
    try {
      // Sources removed in Gemini Notebook since they were sent count as not sent.
      const live = items.some((item) => records[item.path]) ? new Set((await this.api.sourceTitles(target)).keys()) : new Set<string>();
      for (const [index, item] of items.entries()) {
        if (options.signal?.aborted) break;
        options.onProgress?.(index + 1, items.length, item.title);
        const known = records[item.path];
        const existing = known && live.has(known.sourceId) ? known : undefined;
        if (existing && !options.force && existing.mtime >= item.mtime) {
          report.unchanged++;
          report.sourceIds[item.path] = existing.sourceId;
          continue;
        }
        try {
          const sourceId = await this.addSource(target, item.title, noteToSourceText(item.path, await item.read()), call);
          const sameCopy = existing?.sourceId === sourceId;
          // The old copy goes only after the new one is in, so a failure never loses the source. When the
          // answer is the copy that is already there (the text did not really change), nothing is deleted.
          if (existing && !sameCopy) await this.api.deleteSource(target, existing.sourceId).catch(() => undefined);
          records[item.path] = { sourceId, mtime: item.mtime };
          report.sourceIds[item.path] = sourceId;
          if (sameCopy) report.unchanged++;
          else if (existing) report.updated++;
          else report.added++;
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

  /** Keeps the records when a note is renamed or moved. */
  renamed(oldPath: string, newPath: string): boolean {
    let changed = false;
    for (const records of Object.values(this.sent)) {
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
    for (const records of Object.values(this.sent)) {
      if (!records[path]) continue;
      delete records[path];
      changed = true;
    }
    return changed;
  }
}
