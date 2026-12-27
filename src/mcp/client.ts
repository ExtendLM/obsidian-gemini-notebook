// A small MCP client for the ExtendLM server: one POST per call (protocol 2026-07-28: no sessions and no
// initialize), answers as JSON or as a finished event stream, and long-running tools as tasks that are polled.

import { McpError } from "./errors";
import { isRecord, mediaType, parseJson, type HttpResponse, type HttpSend } from "./http";
import { sseDataPayloads } from "./sse";

export const PROTOCOL_VERSION = "2026-07-28";
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

const TASK_POLL_DEFAULT_MS = 2000;
const TASK_POLL_MIN_MS = 1000;
const TASK_POLL_MAX_MS = 10_000;
/** The server ends a task after 15 minutes (exports 50); this only guards against polling forever. */
const TASK_WAIT_LIMIT_MS = 55 * 60_000;

export interface ToolCallOptions {
  /** The task's progress text, as the server words it. */
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
}

export interface AccessTokens {
  accessToken(forceRefresh?: boolean): Promise<string>;
}

type JsonObject = Record<string, unknown>;

const challengeValue = (header: string, name: string): string | undefined => new RegExp(name + '="([^"]*)"').exec(header)?.[1];

/** A tool's failure, from the error object the server puts in the result. */
const toolFailure = (result: JsonObject): McpError => {
  const structured = isRecord(result.structuredContent) ? result.structuredContent : undefined;
  const content = Array.isArray(result.content) ? result.content : [];
  const first = isRecord(content[0]) && typeof content[0].text === "string" ? content[0].text : "";
  const parsed = parseJson(first);
  const error = structured && isRecord(structured.error) ? structured.error : isRecord(parsed) ? parsed : undefined;
  if (error && typeof error.code === "string") {
    return new McpError("tool", error.code, { code: error.code, retryable: error.retryable === true });
  }
  // Plain text without a code is the plan limit notice; it is shown as the server wrote it.
  return new McpError("plan_limit", first || "The action was refused");
};

export class McpClient {
  private nextId = 1;

  constructor(
    private readonly http: HttpSend,
    private readonly resourceUrl: string,
    private readonly tokens: AccessTokens,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
    private readonly now: () => number = Date.now,
  ) {}

  /** Calls a tool and returns its structured result. A tool that runs as a task is followed until it ends. */
  async callTool<T = JsonObject>(name: string, args: JsonObject, options: ToolCallOptions = {}): Promise<T> {
    let result = await this.rpc("tools/call", { name, arguments: args }, name);
    if (result.resultType === "task") result = await this.followTask(result, options);
    if (result.isError === true) throw toolFailure(result);
    if (!isRecord(result.structuredContent)) throw new McpError("protocol", "The tool returned no data");
    return result.structuredContent as T;
  }

  private async followTask(start: JsonObject, options: ToolCallOptions): Promise<JsonObject> {
    const taskId = start.taskId;
    if (typeof taskId !== "string" || !taskId) throw new McpError("protocol", "The server started a task without an id");
    const deadline = this.now() + TASK_WAIT_LIMIT_MS;
    let state = start;
    for (;;) {
      if (typeof state.statusMessage === "string" && state.statusMessage) options.onStatus?.(state.statusMessage);
      if (state.status === "completed") {
        if (!isRecord(state.result)) throw new McpError("protocol", "The task finished without a result");
        return state.result;
      }
      if (state.status === "failed") {
        const data = isRecord(state.error) && isRecord(state.error.data) ? state.error.data : undefined;
        const code = data && typeof data.code === "string" ? data.code : "task_failed";
        throw new McpError("tool", code, { code, retryable: data?.retryable === true });
      }
      if (state.status === "cancelled") throw new McpError("cancelled", "The task was cancelled");
      if (state.status === "input_required") throw new McpError("tool", "input_required", { code: "input_required" });
      if (options.signal?.aborted || this.now() > deadline) {
        await this.rpc("tasks/cancel", { taskId }, taskId).catch(() => undefined);
        throw new McpError(options.signal?.aborted ? "cancelled" : "tool", options.signal?.aborted ? "Cancelled" : "timeout", options.signal?.aborted ? {} : { code: "timeout", retryable: true });
      }
      const interval = typeof state.pollIntervalMs === "number" ? state.pollIntervalMs : TASK_POLL_DEFAULT_MS;
      await this.wait(Math.min(TASK_POLL_MAX_MS, Math.max(TASK_POLL_MIN_MS, interval)));
      state = await this.rpc("tasks/get", { taskId }, taskId);
    }
  }

  private async rpc(method: string, params: JsonObject, name: string): Promise<JsonObject> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.tokens.accessToken(attempt > 0);
      const id = this.nextId++;
      const response = await this.http({
        url: this.resourceUrl,
        method: "POST",
        contentType: "application/json",
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + token,
          "MCP-Protocol-Version": PROTOCOL_VERSION,
          "Mcp-Method": method,
          "Mcp-Name": name,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params: {
            ...params,
            _meta: {
              [META_PROTOCOL_VERSION]: PROTOCOL_VERSION,
              [META_CLIENT_CAPABILITIES]: { extensions: { [TASKS_EXTENSION]: {} } },
            },
          },
        }),
      });
      // An access token the server no longer accepts: refresh once, then give up.
      if (response.status === 401 && attempt === 0) continue;
      return this.readResponse(response, id);
    }
  }

  private readResponse(response: HttpResponse, id: number): JsonObject {
    const { status } = response;
    if (status === 401) throw new McpError("sign_in_required", "The server no longer accepts this session", { status });
    if (status === 403) {
      const challenge = response.headers["www-authenticate"] ?? "";
      if (challengeValue(challenge, "error") === "insufficient_scope") {
        throw new McpError("more_access_required", "More access is needed", { scope: challengeValue(challenge, "scope"), status });
      }
      throw new McpError("protocol", response.text.slice(0, 200) || "Forbidden", { status });
    }
    if (status === 429) {
      const seconds = Number(response.headers["retry-after"]);
      throw new McpError("rate_limited", "Too many requests", { status, retryAfterSeconds: Number.isFinite(seconds) ? seconds : undefined });
    }
    const candidates = mediaType(response) === "text/event-stream" ? sseDataPayloads(response.text).map(parseJson) : [parseJson(response.text)];
    const message = candidates.filter(isRecord).find((candidate) => candidate.id === id && ("result" in candidate || "error" in candidate));
    if (!message) {
      const rejected = candidates.filter(isRecord).find((candidate) => isRecord(candidate.error));
      const text = rejected && isRecord(rejected.error) && typeof rejected.error.message === "string" ? rejected.error.message : response.text.slice(0, 200);
      throw new McpError(status >= 500 || status === 0 ? "network" : "protocol", text || "No answer from the server", { status });
    }
    if (isRecord(message.error)) {
      const data = isRecord(message.error.data) ? message.error.data : undefined;
      throw new McpError("protocol", typeof message.error.message === "string" ? message.error.message : "The server refused the request", {
        status,
        code: data && typeof data.code === "string" ? data.code : undefined,
      });
    }
    if (!isRecord(message.result)) throw new McpError("protocol", "The server sent an empty answer", { status });
    return message.result;
  }
}
