// The ExtendLM tools this plugin uses, with typed inputs and results. Account indexes are strings and "0" is a
// valid one, so they are compared with undefined, never by truthiness.

import { McpError } from "./errors";
import type { McpClient, ToolCallOptions } from "./client";
import { isRecord, type HttpSend } from "./http";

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

export interface AddedSource {
  sourceId: string;
  title: string;
}

export interface Citation {
  number: number;
  sourceIds: string[];
  text?: string;
}

export interface Answer {
  /** Markdown, with the [1] citation marks already in it. */
  text: string;
  conversationId?: string;
  citations: Citation[];
}

/** Text sources are limited to this many characters; longer notes are uploaded as files. */
export const TEXT_SOURCE_MAX_CHARS = 100_000;
export const SOURCE_TITLE_MAX_CHARS = 1024;
/** The most a Gemini Notebook note can hold through ExtendLM. */
export const NOTE_MAX_CHARS = 100_000;
export const NOTE_TITLE_MAX_CHARS = 250;
const PAGE_LIMIT = 200;
const MAX_PAGES = 50;
/** One page of citations is enough for the answer view. */
const ANSWER_MAX_CONTENT_BYTES = 262_144;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** A task tool's result is the data itself; an {operation, data} pair, should the server send one, is unwrapped. */
const taskData = (result: Record<string, unknown>): Record<string, unknown> =>
  typeof result.operation === "string" && isRecord(result.data) ? result.data : result;

const noteId = (result: Record<string, unknown>): string => {
  const id = isRecord(result.item) ? text(result.item.note_id) : "";
  if (!id) throw new McpError("protocol", "The tool returned no note");
  return id;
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

  async notebooks(account: Pick<Account, "extensionConnection" | "authUserId">): Promise<Notebook[]> {
    const items = await this.pages("list_notebooks", { extension_connection: account.extensionConnection, auth_user_id: account.authUserId });
    return items.map((item) => ({
      id: text(item.id),
      title: text(item.title),
      emoji: text(item.emoji),
      sourceCount: typeof item.source_count === "number" ? item.source_count : 0,
    }));
  }

  /** Source titles by id, for naming an answer's citations. */
  async sourceTitles(target: NotebookTarget): Promise<Map<string, string>> {
    const items = await this.pages("list_notebook_sources", this.targetArguments(target));
    return new Map(items.map((item) => [text(item.id), text(item.title)]));
  }

  async addTextSource(target: NotebookTarget, title: string, content: string, options?: ToolCallOptions): Promise<AddedSource> {
    const result = await this.client.callTool(
      "add_text_source",
      { ...this.targetArguments(target), title: title.slice(0, SOURCE_TITLE_MAX_CHARS), content, idempotency_key: this.newKey() },
      options,
    );
    const data = taskData(result);
    return { sourceId: text(data.source_id), title: text(data.title) || title };
  }

  /** Adds a file (a note too long for a text source) through a one-time upload link. */
  async addFileSource(target: NotebookTarget, filename: string, bytes: ArrayBuffer, options?: ToolCallOptions): Promise<AddedSource> {
    const upload = await this.client.callTool("prepare_file_source_upload", {
      extension_connection: target.extensionConnection,
      auth_user_id: target.authUserId,
      filename,
    });
    const headers = isRecord(upload.required_headers) ? upload.required_headers : {};
    const url = text(upload.upload_url);
    if (!url.startsWith("https://") && !url.startsWith("http://127.0.0.1")) throw new McpError("protocol", "The upload link is not valid");
    if (typeof upload.max_bytes === "number" && bytes.byteLength > upload.max_bytes) throw new McpError("tool", "file_too_large", { code: "file_too_large" });
    const sent = await this.http({
      url,
      method: "PUT",
      contentType: text(headers["Content-Type"]) || "application/octet-stream",
      headers: { Authorization: text(headers.Authorization), "Content-Disposition": text(headers["Content-Disposition"]) },
      body: bytes,
    });
    if (sent.status !== 201 && sent.status !== 200) throw new McpError("network", "The upload failed", { status: sent.status });
    const result = await this.client.callTool(
      "add_file_source",
      { ...this.targetArguments(target), resource_id: text(upload.resource_id), idempotency_key: this.newKey() },
      options,
    );
    const data = taskData(result);
    return { sourceId: text(data.source_id), title: text(data.filename) || filename };
  }

  /** The ids of the notes in a notebook's notes list. */
  async noteIds(target: NotebookTarget): Promise<Set<string>> {
    const items = await this.pages("list_notebook_notes", this.targetArguments(target));
    return new Set(items.map((item) => text(item.id)));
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

  async deleteSource(target: NotebookTarget, sourceId: string): Promise<void> {
    await this.client.callTool("delete_source", { ...this.targetArguments(target), source_id: sourceId });
  }

  async ask(target: NotebookTarget, question: string, conversationId: string | undefined, options?: ToolCallOptions): Promise<Answer> {
    const args: Record<string, unknown> = { ...this.targetArguments(target), question, max_content_bytes: ANSWER_MAX_CONTENT_BYTES };
    if (conversationId !== undefined) args.conversation_id = conversationId;
    const data = taskData(await this.client.callTool("ask_notebook", args, options));
    const citations: Citation[] = [];
    for (const citation of Array.isArray(data.citations) ? data.citations : []) {
      if (!isRecord(citation) || typeof citation.citation_number !== "number") continue;
      citations.push({
        number: citation.citation_number,
        sourceIds: Array.isArray(citation.source_ids) ? citation.source_ids.filter((id): id is string => typeof id === "string") : [],
        text: typeof citation.source_text === "string" ? citation.source_text : undefined,
      });
    }
    return {
      text: text(data.answer),
      conversationId: typeof data.conversation_id === "string" ? data.conversation_id : undefined,
      citations,
    };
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
