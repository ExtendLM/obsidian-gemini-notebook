// A stand-in for the ExtendLM MCP server and its OAuth endpoints, for tests: the same paths, headers, checks
// and answer shapes the plugin relies on, with notebooks kept in memory. "Approving" happens by fetching the
// authorization link (see approve() below), which answers like the consent page does after Allow.
//
//   node tests/fakeServer.mjs 28600     runs it alone (GET /__state shows what it holds, POST /__set changes flags)

import { createHash, randomBytes } from "node:crypto";
import http from "node:http";

const PROTOCOL_VERSION = "2026-07-28";
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CONNECTION = "conn_fake_browser_0001";

const TOOL_SCOPES = {
  extension_status: ["notebooks:read"],
  list_notebook_users: ["notebooks:read"],
  list_notebooks: ["notebooks:read"],
  list_notebook_sources: ["notebooks:read", "sources:read"],
  delete_source: ["notebooks:read", "sources:read", "sources:write"],
  list_notebook_notes: ["notebooks:read", "notes:read"],
  update_note: ["notebooks:read", "notes:read", "notes:write"],
  create_note: ["notebooks:read", "notes:write", "tasks:read", "tasks:write"],
  add_text_source: ["notebooks:read", "sources:write", "tasks:read", "tasks:write"],
  prepare_file_source_upload: ["sources:write", "exports:create"],
  add_file_source: ["notebooks:read", "sources:write", "exports:download", "tasks:read", "tasks:write"],
  ask_notebook: ["notebooks:read", "chat:write", "tasks:read", "tasks:write"],
};
const TASK_TOOLS = new Set(["add_text_source", "add_file_source", "ask_notebook", "create_note"]);
const NEEDS_BROWSER = new Set(["list_notebooks", "list_notebook_sources", "delete_source", "list_notebook_notes", "update_note", "create_note", "add_text_source", "prepare_file_source_upload", "add_file_source", "ask_notebook"]);

const token = (prefix) => prefix + randomBytes(24).toString("base64url");
const isLoopback = (url) => url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");

export const startFakeServer = async (port = 0) => {
  const state = {
    extensionConnected: true,
    planLimitReached: false,
    approve: true,
    accessLifetimeSeconds: 18000,
    pollsBeforeDone: 1,
    pageSize: 2,
    users: [{ auth_user_id: "0", is_selected: true, email: "first@example.com" }, { auth_user_id: "1", is_selected: false }],
    notebooks: {
      "0": [
        { id: "nb-research", title: "Research", emoji: "🔬", sources: [{ id: "src-1", title: "Existing paper" }], notes: [] },
        { id: "nb-journal", title: "Journal", emoji: "", sources: [], notes: [] },
        { id: "nb-recipes", title: "Recipes", emoji: "🍲", sources: [], notes: [] },
      ],
      "1": [{ id: "nb-work", title: "Work", emoji: "", sources: [], notes: [] }],
    },
    questions: [],
    // Like the extension: a repeated title and text is answered from memory, also after the source was deleted.
    addedTexts: {},
    uploads: {},
    counters: { registrations: 0, refreshes: 0, toolCalls: 0, taskPolls: 0 },
    clients: {},
    codes: {},
    grants: {},
    tasks: {},
    idempotency: {},
    requests: [],
  };
  let origin = "";
  let nextId = 1;

  const send = (res, status, body, headers = {}) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json", ...headers });
    res.end(text);
  };
  const rpcJson = (res, id, result) => send(res, 200, { jsonrpc: "2.0", id, result });
  const rpcStream = (res, id, result) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.end("event: message\ndata: " + JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n\n");
  };
  const rpcError = (res, status, id, code, message) => send(res, status, { jsonrpc: "2.0", id, error: { code, message } });
  const toolOk = (data) => ({ structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] });
  const toolError = (code) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ code, retryable: true }) }] });

  const grantFor = (req) => {
    const header = req.headers.authorization || "";
    const grant = Object.values(state.grants).find((candidate) => !candidate.revoked && "Bearer " + candidate.accessToken === header);
    return grant && grant.accessExpiresAt > Date.now() ? grant : null;
  };
  const challenge = (extra) => "Bearer " + extra + "resource_metadata=\"" + origin + "/.well-known/oauth-protected-resource/mcp\"";

  const notebook = (args) => (state.notebooks[args.auth_user_id] || []).find((candidate) => candidate.id === args.notebook_id);

  const runTool = (name, args) => {
    if (NEEDS_BROWSER.has(name)) {
      if (!state.extensionConnected || args.extension_connection !== CONNECTION) return toolError("extension_disconnected");
      if (!state.users.some((user) => user.auth_user_id === args.auth_user_id)) return toolError("notebook_user_not_found");
    }
    if (name === "extension_status") {
      return toolOk(state.extensionConnected
        ? { connected: true, state: "connected", enabled_capabilities: ["read"], extension_connection: CONNECTION }
        : { connected: false, state: "disconnected", enabled_capabilities: [] });
    }
    if (name === "list_notebook_users") {
      return toolOk({ connections: state.extensionConnected ? [{ extension_connection: CONNECTION, emails_shared: true, users: state.users }] : [] });
    }
    if (name === "update_note") {
      const note = notebook(args)?.notes.find((candidate) => candidate.id === args.note_id);
      if (!note) return toolError("note_not_found");
      if (!args.title || args.title.length > 250 || typeof args.content !== "string" || args.content.length > 100000) return toolError("invalid_arguments");
      note.title = args.title;
      note.content = args.content;
      return toolOk({ item: { notebook_id: args.notebook_id, note_id: note.id, title: note.title } });
    }
    if (name === "list_notebooks" || name === "list_notebook_sources" || name === "list_notebook_notes") {
      const all = name === "list_notebooks"
        ? (state.notebooks[args.auth_user_id] || []).map((item) => ({ id: item.id, title: item.title, emoji: item.emoji, source_count: item.sources.length }))
        : name === "list_notebook_notes"
          ? (notebook(args)?.notes || []).map((item) => ({ id: item.id, notebook_id: args.notebook_id, title: item.title }))
          : (notebook(args)?.sources || []).map((item) => ({ id: item.id, title: item.title, source_status: "ready" }));
      if (name !== "list_notebooks" && !notebook(args)) return toolError("notebook_not_found");
      const start = args.cursor ? Number(args.cursor.replace("page_", "")) : 0;
      const size = Math.min(args.limit || 200, state.pageSize);
      const result = { items: all.slice(start, start + size) };
      if (start + size < all.length) result.next_cursor = "page_" + (start + size);
      return toolOk(result);
    }
    if (name === "delete_source") {
      const target = notebook(args);
      const index = target ? target.sources.findIndex((source) => source.id === args.source_id) : -1;
      if (index < 0) return toolError("source_not_found");
      target.sources.splice(index, 1);
      return toolOk({ notebook_id: target.id, source_id: args.source_id, deleted: true });
    }
    if (name === "prepare_file_source_upload") {
      if (!/^[^/\\]+\.(txt|md)$/i.test(args.filename || "")) return toolError("invalid_arguments");
      const resourceId = token("exp_");
      state.uploads[resourceId] = { filename: args.filename, authorization: "Bearer " + token("upload_capability_"), bytes: null };
      return toolOk({
        resource_id: resourceId,
        method: "PUT",
        upload_url: origin + "/upload/" + resourceId,
        required_headers: {
          Authorization: state.uploads[resourceId].authorization,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(args.filename),
        },
        upload_expires_at_unix_ms: Date.now() + 600000,
        max_bytes: 268435456,
        expected_mime_type: "application/octet-stream",
        filename: args.filename,
      });
    }
    return toolError("tools_unavailable");
  };

  // What a task tool does when it completes. Returns the tool result (success or error).
  const finishTask = (name, args) => {
    if (!state.extensionConnected) return { failed: "extension_disconnected" };
    const target = notebook(args);
    if (!target) return { failed: "notebook_not_found" };
    if (name === "add_text_source") {
      const remembered = JSON.stringify([target.id, args.title, args.content]);
      if (!state.addedTexts[remembered]) {
        const source = { id: "src-" + nextId++, title: args.title, content: args.content };
        target.sources.push(source);
        state.addedTexts[remembered] = { notebook_id: target.id, source_id: source.id, title: source.title, status: "added", source_status: "unknown" };
      }
      return { result: toolOk(state.addedTexts[remembered]) };
    }
    if (name === "create_note") {
      const note = { id: "note-" + nextId++, title: args.title, content: args.content };
      target.notes.push(note);
      return { result: toolOk({ item: { notebook_id: target.id, note_id: note.id, title: note.title } }) };
    }
    if (name === "add_file_source") {
      const upload = state.uploads[args.resource_id];
      if (!upload || upload.bytes === null) return { failed: "resource_not_ready" };
      const source = { id: "src-" + nextId++, title: upload.filename, content: upload.bytes.toString("utf8"), file: true };
      target.sources.push(source);
      return { result: toolOk({ notebook_id: target.id, resource_id: args.resource_id, filename: upload.filename, source_id: source.id, status: "added" }) };
    }
    const first = target.sources[0];
    const answer = "Answer to: " + args.question + (first ? " [1]" : "") + ". It rests on the notebook.";
    state.questions.push({ notebook_id: target.id, question: args.question, conversation_id: args.conversation_id || null });
    return {
      // The real server's shape: the data itself as structuredContent.
      result: toolOk({
        notebook_id: target.id,
        question: args.question,
        answer,
        conversation_id: args.conversation_id || "conv-" + nextId++,
        stream_id: null,
        is_follow_up: !!args.conversation_id,
        source_ids: first ? [first.id] : [],
        citations: first ? [{ index: 0, citation_number: 1, source_ids: [first.id], source_start: 0, source_end: 10, source_text: "quoted text", answer_ranges: [] }] : [],
        citation_mappings: first ? [{ answer_start: 0, answer_end: answer.indexOf("."), citation_indexes: [0], citation_numbers: [1] }] : [],
      }),
    };
  };

  const handleMcp = (req, res, raw) => {
    if (req.method !== "POST") return send(res, 405, "Method not allowed", { Allow: "POST" });
    const fetchSite = req.headers["sec-fetch-site"];
    if ((fetchSite && fetchSite !== "none" && fetchSite !== "same-origin") || (!fetchSite && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)) {
      return send(res, 403, "cross-origin request detected");
    }
    if (req.headers["mcp-protocol-version"] !== PROTOCOL_VERSION) return rpcError(res, 400, null, -32022, "Unsupported MCP protocol version");
    const grant = grantFor(req);
    if (!grant) return send(res, 401, "MCP bearer authentication failed", { "WWW-Authenticate": challenge("error=\"invalid_token\", ") });
    const accept = req.headers.accept || "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) return send(res, 400, "Accept must contain both 'application/json' and 'text/event-stream'");
    if (!(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, "Content-Type must be 'application/json'");
    let message;
    try { message = JSON.parse(raw); } catch { return rpcError(res, 400, null, -32700, "Parse error"); }
    const params = message.params || {};
    const meta = params._meta || {};
    if (meta[META_VERSION] !== PROTOCOL_VERSION || typeof meta[META_CAPABILITIES] !== "object") return rpcError(res, 400, message.id, -32602, "missing or invalid _meta field");
    const name = message.method === "tools/call" ? params.name : params.taskId;
    if (req.headers["mcp-method"] !== message.method || req.headers["mcp-name"] !== name) return rpcError(res, 400, message.id, -32020, "MCP routing headers do not match the request");
    state.requests.push({ method: message.method, name });

    if (message.method === "tasks/get" || message.method === "tasks/cancel") {
      const task = state.tasks[params.taskId];
      if (!task || task.grant !== grant.id) return rpcError(res, 200, message.id, -32602, "Task is unavailable");
      if (message.method === "tasks/cancel") {
        task.status = "cancelled";
        return rpcJson(res, message.id, { resultType: "complete" });
      }
      state.counters.taskPolls++;
      if (task.status === "working" && ++task.polls >= state.pollsBeforeDone) {
        const outcome = finishTask(task.name, task.args);
        task.status = outcome.failed ? "failed" : "completed";
        task.outcome = outcome;
      }
      const body = { resultType: "complete", taskId: task.id, status: task.status, statusMessage: task.status === "working" ? "Running" : "Done" };
      if (task.status === "working") body.pollIntervalMs = 2000;
      if (task.status === "completed") body.result = task.outcome.result;
      if (task.status === "failed") body.error = { code: -32603, message: "Task execution failed", data: { code: task.outcome.failed } };
      return rpcJson(res, message.id, body);
    }
    if (message.method !== "tools/call") return rpcError(res, 200, message.id, -32601, "Method not found");

    const required = TOOL_SCOPES[params.name];
    if (!required) return rpcStream(res, message.id, toolError("tools_unavailable"));
    const granted = grant.scope.split(" ");
    if (!required.every((scope) => granted.includes(scope))) {
      const all = [...new Set([...granted, ...required])].join(" ");
      return send(res, 403, "MCP authorization requires additional scope", { "WWW-Authenticate": challenge("error=\"insufficient_scope\", scope=\"" + all + "\", ") });
    }
    state.counters.toolCalls++;
    const args = params.arguments || {};
    if (state.planLimitReached && !["extension_status", "list_notebook_users"].includes(params.name)) {
      return rpcJson(res, message.id, { isError: true, content: [{ type: "text", text: "The ExtendLM plan's limit of 500 MCP actions this month has been reached. It resets on January 1. Upgrade ExtendLM or add the MCP add-on to continue." }] });
    }
    if (!TASK_TOOLS.has(params.name)) return rpcStream(res, message.id, runTool(params.name, args));

    if (!meta[META_CAPABILITIES].extensions || !meta[META_CAPABILITIES].extensions[TASKS_EXTENSION]) return rpcError(res, 200, message.id, -32602, "This fake only runs task tools as tasks");
    if (params.name !== "ask_notebook") {
      if (!/^[!-~]{16,128}$/.test(args.idempotency_key || "")) return rpcStream(res, message.id, toolError("invalid_arguments"));
      if (params.name === "add_text_source" && (!args.title || args.title.length > 1024 || typeof args.content !== "string" || args.content.length > 100000)) return rpcStream(res, message.id, toolError("invalid_arguments"));
      if (params.name === "create_note" && (!args.title || args.title.length > 250 || typeof args.content !== "string" || args.content.length > 100000)) return rpcStream(res, message.id, toolError("invalid_arguments"));
    }
    const known = args.idempotency_key && state.idempotency[args.idempotency_key];
    const task = known || { id: token("tsk_"), grant: grant.id, name: params.name, args, status: "working", polls: 0 };
    state.tasks[task.id] = task;
    if (args.idempotency_key) state.idempotency[args.idempotency_key] = task;
    return rpcJson(res, message.id, { resultType: "task", taskId: task.id, status: "working", statusMessage: "Queued", pollIntervalMs: 2000, ttlMs: 900000 });
  };

  const handleOAuth = (req, res, url, raw) => {
    if (url.pathname === "/oauth/register" && req.method === "POST") {
      let metadata;
      try { metadata = JSON.parse(raw); } catch { return send(res, 400, { error: "invalid_client_metadata" }); }
      const redirects = Array.isArray(metadata.redirect_uris) ? metadata.redirect_uris : [];
      const valid = metadata.client_name && redirects.length > 0 && redirects.every((uri) => { try { return isLoopback(new URL(uri)); } catch { return false; } })
        && (metadata.token_endpoint_auth_method === undefined || metadata.token_endpoint_auth_method === "none") && metadata.client_id === undefined;
      if (!valid) return send(res, 400, { error: "invalid_client_metadata" });
      const clientId = token("mcp_client_");
      state.clients[clientId] = { redirects, name: metadata.client_name };
      state.counters.registrations++;
      return send(res, 201, { client_id: clientId, client_name: metadata.client_name, redirect_uris: redirects, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], application_type: "native" });
    }
    if (url.pathname === "/oauth/authorize" && req.method === "GET") {
      const query = url.searchParams;
      const client = state.clients[query.get("client_id")];
      let redirect;
      try { redirect = new URL(query.get("redirect_uri")); } catch { return send(res, 400, { error: "invalid_request" }); }
      const registered = client && client.redirects.some((uri) => { const known = new URL(uri); return isLoopback(redirect) && known.hostname === redirect.hostname && known.pathname === redirect.pathname; });
      if (!registered) return send(res, 400, { error: "invalid_client" });
      const fail = (error) => { redirect.searchParams.set("error", error); redirect.searchParams.set("state", query.get("state") || ""); return redirect; };
      let target;
      if (query.get("response_type") !== "code" || (query.get("code_challenge") || "").length !== 43 || query.get("code_challenge_method") !== "S256" || (query.get("state") || "").length < 8) target = fail("invalid_request");
      else if (!query.get("scope")) target = fail("invalid_scope");
      else if (query.get("resource") && query.get("resource") !== origin + "/mcp") target = fail("invalid_request");
      else if (!state.approve) target = fail("access_denied");
      else {
        const code = token("code_");
        state.codes[code] = { clientId: query.get("client_id"), redirectUri: query.get("redirect_uri"), challenge: query.get("code_challenge"), scope: query.get("scope") };
        redirect.searchParams.set("code", code);
        redirect.searchParams.set("state", query.get("state"));
        redirect.searchParams.set("iss", origin);
        target = redirect;
      }
      // Like the real consent page after a decision: a page that sends the browser on.
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!doctype html><meta http-equiv=\"refresh\" content=\"0;url=" + target.toString().replace(/&/g, "&amp;") + "\"><title>Returning</title>");
    }
    if (url.pathname === "/oauth/token" && req.method === "POST") {
      if (!(req.headers["content-type"] || "").startsWith("application/x-www-form-urlencoded")) return send(res, 400, { error: "invalid_request" });
      const form = new URLSearchParams(raw);
      if (form.get("resource") && form.get("resource") !== origin + "/mcp") return send(res, 400, { error: "invalid_target" });
      const issue = (grant) => {
        grant.accessToken = token("at_");
        grant.refreshToken = token("rt_");
        grant.accessExpiresAt = Date.now() + state.accessLifetimeSeconds * 1000;
        return send(res, 200, { access_token: grant.accessToken, token_type: "bearer", expires_in: state.accessLifetimeSeconds, refresh_token: grant.refreshToken, scope: grant.scope });
      };
      if (form.get("grant_type") === "authorization_code") {
        const code = state.codes[form.get("code")];
        delete state.codes[form.get("code")];
        const verified = code && code.clientId === form.get("client_id") && code.redirectUri === form.get("redirect_uri")
          && createHash("sha256").update(form.get("code_verifier") || "").digest("base64url") === code.challenge;
        if (!verified) return send(res, 400, { error: "invalid_grant" });
        // One grant per client: approving again replaces the earlier one.
        for (const grant of Object.values(state.grants)) if (grant.clientId === code.clientId) grant.revoked = true;
        const grant = { id: token("grant_"), clientId: code.clientId, scope: code.scope, rotated: [], revoked: false };
        state.grants[grant.id] = grant;
        return issue(grant);
      }
      if (form.get("grant_type") === "refresh_token") {
        const presented = form.get("refresh_token");
        const reused = Object.values(state.grants).find((grant) => grant.rotated.includes(presented));
        if (reused) reused.revoked = true;
        const grant = Object.values(state.grants).find((candidate) => !candidate.revoked && candidate.refreshToken === presented && candidate.clientId === form.get("client_id"));
        if (!grant) return send(res, 400, { error: "invalid_grant" });
        grant.rotated.push(presented);
        state.counters.refreshes++;
        return issue(grant);
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/oauth/revoke" && req.method === "POST") {
      const form = new URLSearchParams(raw);
      for (const grant of Object.values(state.grants)) if (grant.refreshToken === form.get("token")) grant.revoked = true;
      return send(res, 200, {});
    }
    return send(res, 404, "Not found");
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, origin);
      try {
        if (url.pathname === "/mcp") return handleMcp(req, res, body.toString("utf8"));
        if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return send(res, 200, { resource: origin + "/mcp", authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: [...new Set(Object.values(TOOL_SCOPES).flat())], resource_name: "Fake ExtendLM MCP Server" });
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          return send(res, 200, { issuer: origin, authorization_endpoint: origin + "/oauth/authorize", token_endpoint: origin + "/oauth/token", registration_endpoint: origin + "/oauth/register", revocation_endpoint: origin + "/oauth/revoke", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true });
        }
        if (url.pathname.startsWith("/oauth/")) return handleOAuth(req, res, url, body.toString("utf8"));
        if (url.pathname.startsWith("/upload/") && req.method === "PUT") {
          const upload = state.uploads[url.pathname.slice("/upload/".length)];
          if (!upload || req.headers.authorization !== upload.authorization || req.headers["content-type"] !== "application/octet-stream" || !(req.headers["content-disposition"] || "").startsWith("attachment;")) return send(res, 403, "Upload refused");
          upload.bytes = body;
          return send(res, 201, {});
        }
        if (url.pathname === "/__state") return send(res, 200, { ...state, tasks: undefined, idempotency: undefined, uploads: Object.fromEntries(Object.entries(state.uploads).map(([id, upload]) => [id, { filename: upload.filename, size: upload.bytes ? upload.bytes.length : null }])) });
        if (url.pathname === "/__set" && req.method === "POST") { Object.assign(state, JSON.parse(body.toString("utf8"))); return send(res, 200, {}); }
        return send(res, 404, "Not found");
      } catch (error) {
        return send(res, 500, String(error && error.stack || error));
      }
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  return { origin, resource: origin + "/mcp", state, close: () => new Promise((resolve) => server.close(resolve)) };
};

/** Acts as the browser: opens the authorization link and follows the page's redirect to the plugin's callback. */
export const approve = async (authorizationUrl) => {
  const page = await (await fetch(authorizationUrl)).text();
  const match = /url=([^"]+)"/.exec(page);
  if (!match) throw new Error("The authorization page has no redirect: " + page.slice(0, 200));
  const target = match[1].replace(/&amp;/g, "&");
  const answer = await fetch(target);
  return { target, status: answer.status, page: await answer.text() };
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const running = await startFakeServer(Number(process.argv[2] || 28600));
  console.log("fake ExtendLM MCP server: " + running.resource);
}
