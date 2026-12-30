// The ExtendLM tools this plugin uses, with typed inputs and results. Account indexes are strings and "0" is a
// valid one, so they are compared with undefined, never by truthiness.

import { McpError } from "./errors";
import type { McpClient, ToolCallOptions } from "./client";
import { isAllowedServerUrl, isRecord, type HttpSend } from "./http";

export interface Account {
  extensionConnection: string;
  authUserId: string;
  email?: string;
  isSelected: boolean;
}

export interface Notebook {
  id: string;
  title: string;
  emoji: string;
  sourceCount: number;
}

/** Where a call goes: the browser connection, the Google account in it, and the notebook. */
export interface NotebookTarget {
  extensionConnection: string;
  authUserId: string;
  notebookId: string;
}

/** An entry of a notebook's source list. Gemini Notebook lists its notes there too. */
export interface NotebookSource {
  id: string;
  title: string;
  /** Gemini Notebook lists a notebook's notes with its sources; a note is not a source. */
  kind: "source" | "note";
  ready: boolean;
  /** Gemini Notebook could not process it; it stays in the list but is never ready. */
  failed: boolean;
  /** What it was added as, in Gemini Notebook's words: PDF, URL, YOUTUBE, TEXT, DRIVE_DOC…; "" when it says nothing. */
  type: string;
  /** When it was added, in milliseconds. Gemini Notebook rarely says this for a source. */
  createdAt?: number;
}

/**
 * The ids a question or a Studio item may name: real sources that are ready and switched on. A note's id
 * is refused as a source ("source_not_found"), so the notes in the list are never among them.
 */
export const usableSourceIds = (sources: readonly NotebookSource[], isOn: (id: string) => boolean): string[] =>
  sources.filter((source) => source.kind === "source" && source.ready && isOn(source.id)).map((source) => source.id);

export interface NotebookNote {
  id: string;
  title: string;
  content: string;
}

/** A source's text as Gemini Notebook holds it. */
export interface SourceText {
  title: string;
  content: string;
  /** The web page or video it was added from. */
  url?: string;
}

export interface AddedSource {
  sourceId: string;
  /** More ids when Gemini Notebook split the file into several sources. */
  partIds: string[];
  title: string;
}

export interface Citation {
  number: number;
  sourceIds: string[];
  text?: string;
}

/** One question and its answer in a conversation that Gemini Notebook holds. */
export interface ChatTurn {
  question: string;
  text: string;
  citations: Citation[];
}

export interface NotebookChat {
  conversationId?: string;
  /** Oldest first. */
  turns: ChatTurn[];
}

export interface Answer {
  /** Markdown, with the [1] citation marks already in it. */
  text: string;
  conversationId?: string;
  citations: Citation[];
}

export type ArtifactLifecycle = "generating" | "ready" | "failed" | "unknown" | "scheduled" | "review";

/** A Studio item of a notebook. */
export interface Artifact {
  id: string;
  title: string;
  kind: string;
  lifecycle: ArtifactLifecycle;
  /** When it was made, in milliseconds. */
  createdAt?: number;
}

/** What the account's Gemini Notebook plan allows. A value the server does not give stays undefined. */
export interface NotebookLimits {
  planName?: string;
  tier?: string;
  /** Sources in one notebook. */
  sourceLimit?: number;
  /** Notebooks in the account. */
  notebookLimit?: number;
}

export interface UsageWindow {
  kind: "five_hour" | "weekly";
  remainingPercent: number;
  /** When the window starts anew, in milliseconds. */
  resetsAt?: number;
}

/** The account's usage meter: how much of each window is left, and what there is not enough left for now. */
export interface NotebookUsage {
  status: "metered" | "not_metered" | "unavailable";
  windows: UsageWindow[];
  /** The metered actions without enough quota now, named as the server names them: audio_overview, chat… */
  exhausted: string[];
}

export interface GenerateRequest {
  /** The generating tool, such as generate_report. */
  tool: string;
  sourceIds: string[];
  language: string;
  prompt?: string;
  options: Record<string, string | number | boolean | string[]>;
}

export interface ExportedFile {
  filename: string;
  mimeType: string;
  bytes: ArrayBuffer;
}

/** Text sources are limited to this many characters; longer notes are uploaded as files. */
export const TEXT_SOURCE_MAX_CHARS = 100_000;
export const SOURCE_TITLE_MAX_CHARS = 1024;
/** The most a Gemini Notebook note can hold through ExtendLM. */
export const NOTE_MAX_CHARS = 100_000;
export const NOTE_TITLE_MAX_CHARS = 250;
export const NOTEBOOK_TITLE_MAX_CHARS = 250;

/** File types Gemini Notebook takes as sources through ExtendLM, besides notes. */
export const UPLOAD_EXTENSIONS: readonly string[] = [
  "pdf", "epub", "txt", "docx", "csv",
  "avif", "bmp", "gif", "ico", "jp2", "png", "webp", "tif", "tiff", "heic", "heif", "jpeg", "jpg", "jpe",
  "3g2", "3gp", "aac", "aif", "aifc", "aiff", "amr", "au", "avi", "cda", "m4a", "mid", "mp3", "mp4", "mpeg", "ogg", "opus", "ra", "ram", "snd", "wav", "wma",
];

const PAGE_LIMIT = 200;
// A source's text is read in pages of this size.
const SOURCE_PAGE_BYTES = 1_048_576;
// A conversation is read a page at a time, up to this many pages. The server also ends a page by its size.
const CHAT_MAX_PAGES = 20;
const MAX_PAGES = 50;
/** One page of citations is enough for the answer view. */
const ANSWER_MAX_CONTENT_BYTES = 262_144;
const LIFECYCLES: readonly string[] = ["generating", "ready", "failed", "unknown", "scheduled", "review"];

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const readCitations = (value: unknown): Citation[] => {
  const citations: Citation[] = [];
  for (const citation of Array.isArray(value) ? value : []) {
    if (!isRecord(citation) || typeof citation.citation_number !== "number") continue;
    citations.push({
      number: citation.citation_number,
      sourceIds: strings(citation.source_ids),
      text: typeof citation.source_text === "string" ? citation.source_text : undefined,
    });
  }
  return citations;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** A task tool's result is the data itself; an {operation, data} pair, should the server send one, is unwrapped. */
const taskData = (result: Record<string, unknown>): Record<string, unknown> =>
  typeof result.operation === "string" && isRecord(result.data) ? result.data : result;

const noteId = (result: Record<string, unknown>): string => {
  const id = isRecord(result.item) ? text(result.item.note_id) : "";
  if (!id) throw new McpError("protocol", "The tool returned no note");
  return id;
};

const extensionOf = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
};

export class ExtendLMApi {
  constructor(
    private readonly client: McpClient,
    private readonly http: HttpSend,
    private readonly newKey: () => string,
  ) {}

  /** Whether the ExtendLM extension in the browser is connected to the server right now. */
  async extensionConnected(): Promise<boolean> {
    const status = await this.client.callTool("extension_status", {});
    return status.connected === true;
  }

  /** Every Google account signed in to Gemini Notebook, across the connected browsers. */
  async accounts(): Promise<Account[]> {
    const result = await this.client.callTool("list_notebook_users", {});
    const accounts: Account[] = [];
    for (const connection of Array.isArray(result.connections) ? result.connections : []) {
      if (!isRecord(connection) || typeof connection.extension_connection !== "string") continue;
      for (const user of Array.isArray(connection.users) ? connection.users : []) {
        if (!isRecord(user) || typeof user.auth_user_id !== "string") continue;
        accounts.push({
          extensionConnection: connection.extension_connection,
          authUserId: user.auth_user_id,
          email: typeof user.email === "string" ? user.email : undefined,
          isSelected: user.is_selected === true,
        });
      }
    }
    return accounts;
  }

  /** The plan of the account and what it allows: how many sources a notebook takes, how many notebooks. */
  async limits(account: Pick<Account, "extensionConnection" | "authUserId">): Promise<NotebookLimits> {
    const result = await this.client.callTool("get_notebooklm_capabilities", { extension_connection: account.extensionConnection, auth_user_id: account.authUserId });
    const found = isRecord(result.capabilities) ? result.capabilities : {};
    const count = (value: unknown): number | undefined => (typeof value === "number" && value > 0 ? Math.floor(value) : undefined);
    return { planName: text(found.plan_name) || undefined, tier: text(found.tier) || undefined, sourceLimit: count(found.source_limit), notebookLimit: count(found.notebook_limit) };
  }

  /** The account's usage meter, as Gemini Notebook reads it now. */
  async usage(account: Pick<Account, "extensionConnection" | "authUserId">): Promise<NotebookUsage> {
    const result = await this.client.callTool("get_gemini_notebook_usage", { extension_connection: account.extensionConnection, auth_user_id: account.authUserId });
    const windows: UsageWindow[] = [];
    for (const item of Array.isArray(result.windows) ? result.windows : []) {
      if (!isRecord(item) || (item.kind !== "five_hour" && item.kind !== "weekly") || typeof item.remaining_percent !== "number") continue;
      windows.push({ kind: item.kind, remainingPercent: item.remaining_percent, resetsAt: typeof item.resets_at_unix_ms === "number" ? item.resets_at_unix_ms : undefined });
    }
    const exhausted: string[] = [];
    for (const item of Array.isArray(result.actions) ? result.actions : []) {
      if (isRecord(item) && item.has_sufficient_quota === false && text(item.action)) exhausted.push(text(item.action));
    }
    const status = result.status === "metered" || result.status === "not_metered" ? result.status : "unavailable";
    return { status, windows, exhausted };
  }

  async notebooks(account: Pick<Account, "extensionConnection" | "authUserId">): Promise<Notebook[]> {
    const items = await this.pages("list_notebooks", { extension_connection: account.extensionConnection, auth_user_id: account.authUserId });
    return items.map((item) => ({
      id: text(item.id),
      title: text(item.title),
      emoji: text(item.emoji),
      sourceCount: typeof item.source_count === "number" ? item.source_count : 0,
    }));
  }

  async createNotebook(account: Pick<Account, "extensionConnection" | "authUserId">, title: string): Promise<Notebook> {
    const result = taskData(
      await this.client.callTool("create_notebook", {
        extension_connection: account.extensionConnection,
        auth_user_id: account.authUserId,
        title: title.slice(0, NOTEBOOK_TITLE_MAX_CHARS),
        idempotency_key: this.newKey(),
      }),
    );
    const id = isRecord(result.item) ? text(result.item.notebook_id) : "";
    if (!id) throw new McpError("protocol", "The tool returned no notebook");
    return { id, title, emoji: "", sourceCount: 0 };
  }

  /** The notebook's source list, in Gemini Notebook's order. */
  async sources(target: NotebookTarget): Promise<NotebookSource[]> {
    const items = await this.pages("list_notebook_sources", this.targetArguments(target));
    return items.map((item) => ({
      id: text(item.id),
      title: text(item.title),
      kind: item.item_kind === "note" ? "note" : "source",
      ready: item.source_status === "ready",
      failed: item.source_status === "failed",
      type: text(item.type) || text(item.source_type),
      createdAt: typeof item.created_at_unix_ms === "number" && item.created_at_unix_ms > 0 ? item.created_at_unix_ms : undefined,
    }));
  }

  /** A source's full text, as Markdown where Gemini Notebook has its structure. Never a partial text. */
  async sourceText(target: NotebookTarget, id: string): Promise<SourceText> {
    const args = { ...this.targetArguments(target), source_id: id, parse_markdown: true, max_content_bytes: SOURCE_PAGE_BYTES };
    const cursors = new Set<string>();
    let cursor = "";
    let content = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.client.callTool("get_notebook_source", cursor ? { ...args, cursor } : args);
      if (typeof result.content !== "string" || !isRecord(result.source) || result.source.id !== id) throw new McpError("protocol", "Invalid notebook source");
      content += result.content;
      cursor = text(result.next_cursor);
      if (!cursor) return { title: text(result.source.title), content, url: typeof result.source.url === "string" && result.source.url ? result.source.url : undefined };
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    }
    throw new McpError("protocol", "Incomplete notebook source");
  }

  /** Source titles by id, for naming an answer's citations and for knowing what is still there. */
  async sourceTitles(target: NotebookTarget): Promise<Map<string, string>> {
    return new Map((await this.sources(target)).map((source) => [source.id, source.title]));
  }

  async addTextSource(target: NotebookTarget, title: string, content: string, options?: ToolCallOptions): Promise<AddedSource> {
    const result = await this.client.callTool(
      "add_text_source",
      { ...this.targetArguments(target), title: title.slice(0, SOURCE_TITLE_MAX_CHARS), content, idempotency_key: this.newKey() },
      options,
    );
    const data = taskData(result);
    return { sourceId: text(data.source_id), partIds: [], title: text(data.title) || title };
  }

  /**
   * Adds a file as a source through a one-time upload link. PDFs and EPUBs have their own tools, and Gemini
   * Notebook may split a large one into several sources.
   */
  async addFileSource(target: NotebookTarget, filename: string, bytes: ArrayBuffer, options?: ToolCallOptions): Promise<AddedSource> {
    const extension = extensionOf(filename);
    const [prepareTool, addTool] =
      extension === "pdf" ? ["prepare_pdf_source_upload", "add_pdf_source"] : extension === "epub" ? ["prepare_epub_source_upload", "add_epub_source"] : ["prepare_file_source_upload", "add_file_source"];
    const upload = await this.client.callTool(prepareTool, { extension_connection: target.extensionConnection, auth_user_id: target.authUserId, filename });
    const headers = isRecord(upload.required_headers) ? upload.required_headers : {};
    if (!isAllowedServerUrl(upload.upload_url)) throw new McpError("protocol", "The upload link is not valid");
    if (typeof upload.max_bytes === "number" && bytes.byteLength > upload.max_bytes) throw new McpError("tool", "file_too_large", { code: "file_too_large" });
    const sent = await this.http({
      url: upload.upload_url,
      method: "PUT",
      contentType: text(headers["Content-Type"]) || "application/octet-stream",
      headers: { Authorization: text(headers.Authorization), "Content-Disposition": text(headers["Content-Disposition"]) },
      body: bytes,
    });
    if (sent.status !== 201 && sent.status !== 200) throw new McpError("network", "The upload failed", { status: sent.status });
    const data = taskData(await this.client.callTool(addTool, { ...this.targetArguments(target), resource_id: text(upload.resource_id), idempotency_key: this.newKey() }, options));
    const ids = text(data.source_id) ? [text(data.source_id)] : strings(data.source_ids);
    const first = ids[0];
    if (!first) throw new McpError("protocol", "The tool returned no source");
    return { sourceId: first, partIds: ids.slice(1), title: text(data.filename) || filename };
  }

  async deleteSource(target: NotebookTarget, sourceId: string): Promise<void> {
    await this.client.callTool("delete_source", { ...this.targetArguments(target), source_id: sourceId });
  }

  async notes(target: NotebookTarget): Promise<Pick<NotebookNote, "id" | "title">[]> {
    const items = await this.pages("list_notebook_notes", this.targetArguments(target));
    return items.map((item) => ({ id: text(item.id), title: text(item.title) })).filter((note) => note.id);
  }

  async noteIds(target: NotebookTarget): Promise<Set<string>> {
    return new Set((await this.notes(target)).map((item) => item.id));
  }

  /** The cursor is on the item. Never write a partial snapshot to the vault. */
  async note(target: NotebookTarget, id: string): Promise<NotebookNote> {
    const args = { ...this.targetArguments(target), note_id: id, max_content_bytes: 524288 };
    const cursors = new Set<string>();
    let cursor = "";
    let content = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const { item } = await this.client.callTool("get_notebook_note", cursor ? { ...args, cursor } : args);
      if (!isRecord(item) || item.id !== id || item.notebook_id !== target.notebookId || typeof item.content !== "string" || typeof item.title !== "string") {
        throw new McpError("protocol", "Invalid notebook note");
      }
      content += item.content;
      cursor = text(item.next_cursor);
      if (!cursor) return { id, title: item.title, content };
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    }
    throw new McpError("protocol", "Incomplete notebook note");
  }

  /** Adds a note to the notebook's notes list and returns its id. */
  async createNote(target: NotebookTarget, title: string, content: string, options?: ToolCallOptions): Promise<string> {
    const result = await this.client.callTool(
      "create_note",
      { ...this.targetArguments(target), title: title.slice(0, NOTE_TITLE_MAX_CHARS), content, idempotency_key: this.newKey() },
      options,
    );
    return noteId(taskData(result));
  }

  /** Replaces a note's title and text. Fails with note_not_found when the note is gone. */
  async updateNote(target: NotebookTarget, id: string, title: string, content: string): Promise<string> {
    const result = await this.client.callTool("update_note", { ...this.targetArguments(target), note_id: id, title: title.slice(0, NOTE_TITLE_MAX_CHARS), content });
    return noteId(result);
  }

  /** Asks the notebook. With sourceIds, only those sources are used for the answer. */
  async ask(target: NotebookTarget, question: string, conversationId: string | undefined, options?: ToolCallOptions & { sourceIds?: string[] }): Promise<Answer> {
    const args: Record<string, unknown> = { ...this.targetArguments(target), question, max_content_bytes: ANSWER_MAX_CONTENT_BYTES };
    if (conversationId !== undefined) args.conversation_id = conversationId;
    if (options?.sourceIds) args.source_ids = options.sourceIds;
    const data = taskData(await this.client.callTool("ask_notebook", args, options));
    return {
      text: text(data.answer),
      conversationId: typeof data.conversation_id === "string" ? data.conversation_id : undefined,
      citations: readCitations(data.citations),
    };
  }

  /**
   * The notebook's latest conversation in Gemini Notebook, with at most its last `keep` turns. This is the
   * conversation the browser shows, so a question that names its id continues it.
   */
  async lastChat(target: NotebookTarget, keep: number): Promise<NotebookChat> {
    const turns: ChatTurn[] = [];
    let conversationId: string | undefined;
    let cursor: string | undefined;
    // Pages come oldest first, so the newest turns are on the last one.
    for (let page = 0; page < CHAT_MAX_PAGES; page++) {
      const args = { ...this.targetArguments(target), limit: PAGE_LIMIT };
      const result = await this.client.callTool("get_last_notebook_chat", cursor === undefined ? args : { ...args, cursor });
      if (typeof result.conversation_id === "string") conversationId = result.conversation_id;
      for (const turn of Array.isArray(result.turns) ? result.turns : []) {
        // A question that is still being answered in the browser has no answer yet.
        if (!isRecord(turn) || !text(turn.question) || !text(turn.answer)) continue;
        turns.push({ question: text(turn.question), text: text(turn.answer), citations: readCitations(turn.citations) });
      }
      // Only the newest turns are wanted, however long the conversation is.
      if (turns.length > keep) turns.splice(0, turns.length - keep);
      if (typeof result.next_cursor !== "string" || !result.next_cursor) break;
      cursor = result.next_cursor;
    }
    return { conversationId, turns };
  }

  // Studio

  /** The dedicated list includes older maps, even when only stored as notes. */
  async mindMaps(target: NotebookTarget): Promise<{ id: string; title: string }[]> {
    const items = await this.pages("list_notebook_mind_maps", this.targetArguments(target));
    return items.filter((item) => item.storage === "note" || item.is_ready === true || item.lifecycle === "ready")
      .map((item) => ({ id: text(item.id), title: text(item.title) })).filter((map) => map.id);
  }

  async artifacts(target: NotebookTarget): Promise<Artifact[]> {
    const items = await this.pages("list_notebook_artifacts", this.targetArguments(target));
    return items.map((item) => ({
      id: text(item.id),
      title: text(item.title),
      // The list calls these overviews. Studio and the export tool use the shorter names.
      kind: item.kind === "audio_overview" ? "audio" : item.kind === "video_overview" ? "video" : text(item.kind),
      lifecycle: (LIFECYCLES.includes(text(item.lifecycle)) ? text(item.lifecycle) : "unknown") as ArtifactLifecycle,
      createdAt: typeof item.created_at_seconds === "number" && item.created_at_seconds > 0 ? item.created_at_seconds * 1000 + (typeof item.created_at_nanos === "number" ? Math.floor(item.created_at_nanos / 1e6) : 0) : undefined,
    }));
  }

  /** Starts a Studio item and returns its id; Gemini Notebook finishes it later. */
  async generate(target: NotebookTarget, request: GenerateRequest, options?: ToolCallOptions): Promise<string> {
    const args: Record<string, unknown> = { ...this.targetArguments(target), source_ids: request.sourceIds, language: request.language, ...request.options, idempotency_key: this.newKey() };
    // The service requires a style for brief and explainer videos and forbids it for vertical ones.
    if (request.tool === "generate_video_overview" && args.format !== "vertical") args.visual_style ??= "auto_select";
    if (request.prompt?.trim()) args.prompt = request.prompt.trim();
    const data = taskData(await this.client.callTool(request.tool, args, options));
    const id = text(data.artifact_id);
    if (!id) throw new McpError("protocol", "The tool returned no Studio item");
    return id;
  }

  /** Exports a finished Studio item and downloads the file. */
  async exportArtifact(target: NotebookTarget, artifactId: string, kind: string, format: string, options?: ToolCallOptions): Promise<ExportedFile> {
    let file = taskData(await this.client.callTool("export_artifact", { ...this.targetArguments(target), artifact_id: artifactId, artifact_kind: kind, format, delivery: "resource" }, options));
    // An export held on the server is fetched through a short-lived download link.
    if (typeof file.download_url !== "string" && text(file.resource_id)) file = { ...file, ...(await this.client.callTool("get_export_download", { resource_id: text(file.resource_id) })) };
    if (!isAllowedServerUrl(file.download_url)) throw new McpError("protocol", "The export has no download link");
    const response = await this.http({ url: file.download_url, method: "GET", binary: true });
    if (response.status !== 200 || !response.bytes) throw new McpError("network", "The download failed", { status: response.status });
    return { filename: text(file.filename), mimeType: text(file.mime_type), bytes: response.bytes };
  }

  async deleteArtifact(target: NotebookTarget, artifactId: string): Promise<void> {
    await this.client.callTool("delete_artifact", { ...this.targetArguments(target), artifact_id: artifactId });
  }

  private targetArguments(target: NotebookTarget): Record<string, unknown> {
    return { extension_connection: target.extensionConnection, auth_user_id: target.authUserId, notebook_id: target.notebookId };
  }

  private async pages(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.client.callTool(tool, cursor === undefined ? { ...args, limit: PAGE_LIMIT } : { ...args, limit: PAGE_LIMIT, cursor });
      for (const item of Array.isArray(result.items) ? result.items : []) if (isRecord(item)) items.push(item);
      if (typeof result.next_cursor !== "string" || !result.next_cursor) break;
      cursor = result.next_cursor;
    }
    return items;
  }
}
