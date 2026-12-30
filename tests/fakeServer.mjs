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

// Generating tools: the kind each makes and the options it refuses to go without.
const GENERATORS = {
  // Like the real server: Immersive is sized in minutes and takes no length; the others need a length, and
  // "long" is for English deep dives.
  generate_audio_overview: {
    kind: "audio",
    required: ["format"],
    valid: (args) =>
      args.format === "immersive"
        ? args.length === undefined && (args.duration_minutes === undefined || [5, 10, 20, 30, 40].includes(args.duration_minutes))
        : ["default", "short", "long"].includes(args.length) && args.duration_minutes === undefined && (args.length !== "long" || (args.language === "en" && args.format === "deep_dive")),
  },
  // A style goes with every format but vertical (Short); "custom" needs its description.
  generate_video_overview: {
    kind: "video",
    required: ["format"],
    valid: (args) =>
      (args.review === undefined || typeof args.review === "boolean") &&
      (args.format === "vertical"
        ? args.visual_style === undefined && args.custom_visual_style === undefined
        : typeof args.visual_style === "string" && (args.visual_style === "custom" ? typeof args.custom_visual_style === "string" && /\S/.test(args.custom_visual_style) : args.custom_visual_style === undefined)),
  },
  generate_report: { kind: "report", required: ["format", "prompt"] },
  generate_quiz: {
    kind: "quiz",
    required: ["count", "difficulty"],
    valid: (args) => (args.include_images === undefined || typeof args.include_images === "boolean") && (args.question_types === undefined || (Array.isArray(args.question_types) && args.question_types.length > 0)),
  },
  generate_flashcards: { kind: "flashcards", required: ["count", "difficulty"] },
  generate_mind_map: { kind: "mind_map", required: [] },
  generate_slide_deck: { kind: "slide_deck", required: ["format", "length"], valid: (args) => args.review === undefined || typeof args.review === "boolean" },
  generate_infographic: { kind: "infographic", required: ["orientation", "visual_style", "detail_level"] },
};
const UPLOAD_NAMES = {
  prepare_file_source_upload: /^[^/\\]+\.(txt|md|docx|csv|png|jpe?g|gif|webp|mp3|m4a|wav|mp4)$/i,
  prepare_pdf_source_upload: /^[^/\\]+\.pdf$/i,
  prepare_epub_source_upload: /^[^/\\]+\.epub$/i,
};

const TOOL_SCOPES = {
  extension_status: ["notebooks:read"],
  list_notebook_users: ["notebooks:read"],
  get_notebooklm_capabilities: ["notebooks:read"],
  get_gemini_notebook_usage: ["notebooks:read"],
  list_notebooks: ["notebooks:read"],
  list_notebook_sources: ["notebooks:read", "sources:read"],
  delete_source: ["notebooks:read", "sources:read", "sources:write"],
  list_notebook_notes: ["notebooks:read", "notes:read"],
  get_notebook_note: ["notebooks:read", "notes:read"],
  get_notebook_source: ["notebooks:read", "sources:read"],
  list_notebook_mind_maps: ["notebooks:read", "artifacts:read"],
  update_note: ["notebooks:read", "notes:read", "notes:write"],
  create_note: ["notebooks:read", "notes:write", "tasks:read", "tasks:write"],
  create_notebook: ["notebooks:write", "tasks:read", "tasks:write"],
  prepare_pdf_source_upload: ["sources:write", "exports:create"],
  prepare_epub_source_upload: ["sources:write", "exports:create"],
  add_pdf_source: ["notebooks:read", "sources:write", "exports:download", "tasks:read", "tasks:write"],
  add_epub_source: ["notebooks:read", "sources:write", "exports:download", "tasks:read", "tasks:write"],
  list_notebook_artifacts: ["notebooks:read", "artifacts:read"],
  export_artifact: ["notebooks:read", "artifacts:read", "exports:create", "exports:download", "tasks:read", "tasks:write"],
  get_export_download: ["exports:download"],
  delete_artifact: ["notebooks:read", "artifacts:read", "artifacts:write"],
  ...Object.fromEntries(Object.keys(GENERATORS).map((tool) => [tool, ["notebooks:read", "artifacts:create", "tasks:read", "tasks:write"]])),
  add_text_source: ["notebooks:read", "sources:write", "tasks:read", "tasks:write"],
  prepare_file_source_upload: ["sources:write", "exports:create"],
  add_file_source: ["notebooks:read", "sources:write", "exports:download", "tasks:read", "tasks:write"],
  ask_notebook: ["notebooks:read", "chat:write", "tasks:read", "tasks:write"],
  get_last_notebook_chat: ["notebooks:read", "chat:read"],
};
const TASK_TOOLS = new Set(["add_text_source", "add_file_source", "add_pdf_source", "add_epub_source", "ask_notebook", "create_note", "create_notebook", "export_artifact", ...Object.keys(GENERATORS)]);
// Task tools that take no idempotency key.
const KEYLESS_TASKS = new Set(["ask_notebook", "export_artifact"]);
const NEEDS_BROWSER = new Set(["list_notebooks", "list_notebook_sources", "delete_source", "list_notebook_notes", "update_note", "create_note", "create_notebook", "prepare_pdf_source_upload", "prepare_epub_source_upload", "add_pdf_source", "add_epub_source", "list_notebook_artifacts", "export_artifact", "delete_artifact", ...Object.keys(GENERATORS), "add_text_source", "prepare_file_source_upload", "add_file_source", "ask_notebook"]);

for (const name of ["get_notebook_note", "get_notebook_source", "list_notebook_mind_maps", "get_last_notebook_chat", "get_notebooklm_capabilities", "get_gemini_notebook_usage"]) NEEDS_BROWSER.add(name);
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
    // What the account's Gemini Notebook plan allows, and its usage meter.
    planName: "Google AI Pro",
    sourceLimit: 300,
    notebookLimit: 500,
    usage: {
      status: "metered",
      generate_later_available: false,
      windows: [
        { kind: "five_hour", used_percent: 27, remaining_percent: 73, resets_at_unix_ms: Date.UTC(2030, 0, 15, 18, 40) },
        { kind: "weekly", used_percent: 9, remaining_percent: 91, resets_at_unix_ms: null },
      ],
      actions: [
        { action: "chat", has_sufficient_quota: true, estimated_cost_percent: 1 },
        { action: "video_overview", has_sufficient_quota: false, estimated_cost_percent: 40 },
      ],
    },
    users: [{ auth_user_id: "0", is_selected: true, email: "first@example.com" }, { auth_user_id: "1", is_selected: false }],
    notebooks: {
      "0": [
        { id: "nb-research", title: "Research", emoji: "🔬", sources: [{ id: "src-1", title: "Existing paper" }], notes: [], artifacts: [{ id: "art-audio", title: "Deep dive", kind: "audio", lifecycle: "ready", checks: 0 }] },
        { id: "nb-journal", title: "Journal", emoji: "", sources: [], notes: [] },
        { id: "nb-recipes", title: "Recipes", emoji: "🍲", sources: [], notes: [] },
      ],
      "1": [{ id: "nb-work", title: "Work", emoji: "", sources: [], notes: [] }],
    },
    // A PDF or EPUB becomes this many sources.
    documentParts: 1,
    // A generated item is ready once the Studio list was read this many times.
    artifactChecksBeforeReady: 2,
    failGeneration: false,
    exports: {},
    questions: [],
    // notebook id → the latest conversation Gemini Notebook holds for it: { conversation_id, turns }. A test
    // can put one here as if it had been held in the browser.
    chats: {},
    chatPageSize: 2,
    // How long a download waits before it answers, to see what the plugin shows meanwhile.
    downloadDelayMs: 0,
    // What /ext/obsidian-studio.json answers: a config, any other text (a web page), or nothing (no such file).
    studioConfig: null,
    studioConfigReads: 0,
    // Prepared answers by question, for demos: { answer, citations: [{ source: "<source title>", text }] }.
    answers: {},
    // Like the extension: a repeated title and text is answered from memory, also after the source was deleted.
    addedTexts: {},
    uploads: {},
    counters: { registrations: 0, refreshes: 0, toolCalls: 0, taskPolls: 0 },
    // tool name → how often it was called
    calls: {},
    clients: {},
    codes: {},
    grants: {},
    tasks: {},
    idempotency: {},
    requests: [],
  };
  let origin = "";
  // Above the ids of what the notebooks start with.
  let nextId = 10;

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

  const notebook = (args) => {
    const found = (state.notebooks[args.auth_user_id] || []).find((candidate) => candidate.id === args.notebook_id);
    if (found) {
      found.notes ??= [];
      found.artifacts ??= [];
    }
    return found;
  };
  const exportedContent = (artifact) => {
    if (artifact.kind === "mind_map") return { mime: "application/json; charset=utf-8", extension: "json", bytes: Buffer.from(JSON.stringify({ name: artifact.title, children: [{ name: "First branch", children: [{ name: "A \"quoted\" leaf" }] }, { name: "Second branch" }] })) };
    if (artifact.kind === "audio") return { mime: "audio/mp4", extension: "m4a", bytes: Buffer.from([0, 1, 2, 3, 250, 251, 252]) };
    if (artifact.kind === "infographic") return { mime: "image/png", extension: "png", bytes: Buffer.from([137, 80, 78, 71]) };
    if (artifact.kind === "slide_deck") return { mime: "application/pdf", extension: "pdf", bytes: Buffer.from("%PDF-fake") };
    if (artifact.kind === "video") return { mime: "video/mp4", extension: "mp4", bytes: Buffer.from([9, 8, 7]) };
    return { mime: "text/markdown; charset=utf-8", extension: "md", bytes: Buffer.from("# " + artifact.title + "\n\nMade by the fake server.\n") };
  };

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
    if (name === "get_notebooklm_capabilities") {
      return toolOk({ authenticated: true, capabilities: { plan_name: state.planName, tier: "NOTEBOOKLM_TIER_PRO", source_limit: state.sourceLimit, notebook_limit: state.notebookLimit, output_language: null } });
    }
    if (name === "get_gemini_notebook_usage") return toolOk(state.usage);
    if (name === "list_notebook_mind_maps") {
      const maps = (notebook(args)?.artifacts ?? []).filter((item) => item.kind === "mind_map");
      return toolOk({ items: maps.map((map) => ({ ...map, storage: "artifact" })) });
    }
    if (name === "get_notebook_source") {
      // A note listed with the sources is read by its id too.
      const listedNote = notebook(args)?.notes.find((candidate) => candidate.id === args.source_id);
      const source = notebook(args)?.sources.find((candidate) => candidate.id === args.source_id) ?? listedNote;
      if (!source) return toolError("source_not_found");
      // A source that was not added as text has the text Gemini Notebook took from it.
      const content = source.content ?? "Text of " + source.title + ".";
      const offset = Number(args.cursor || 0);
      const end = offset + (state.sourcePageSize || 1048576);
      const result = { content: content.slice(offset, end), content_format: args.parse_markdown ? "markdown" : "text", source: { id: source.id, title: source.title, source_status: "ready", item_kind: "source", url: source.url ?? null } };
      if (end < content.length) result.next_cursor = String(end);
      return toolOk(result);
    }
    if (name === "get_notebook_note") {
      const note = notebook(args)?.notes.find((candidate) => candidate.id === args.note_id);
      if (!note) return toolError("note_not_found");
      const offset = Number(args.cursor || 0);
      const end = offset + (state.notePageSize || 524288);
      return toolOk({ item: { ...note, notebook_id: args.notebook_id, content: note.content.slice(offset, end), next_cursor: end < note.content.length ? String(end) : "" } });
    }
    if (name === "update_note") {
      const note = notebook(args)?.notes.find((candidate) => candidate.id === args.note_id);
      if (!note) return toolError("note_not_found");
      if (!args.title || args.title.length > 250 || typeof args.content !== "string" || args.content.length > 100000) return toolError("invalid_arguments");
      note.title = args.title;
      note.content = args.content;
      return toolOk({ item: { notebook_id: args.notebook_id, note_id: note.id, title: note.title } });
    }
    if (name === "get_export_download") {
      const exported = state.exports[args.resource_id];
      if (!exported) return toolError("resource_not_found");
      return toolOk({ download_url: origin + "/download/" + args.resource_id, filename: exported.filename, mime_type: exported.mime, byte_size: exported.bytes.length, download_expires_at_unix_ms: Date.now() + 600000 });
    }
    if (name === "delete_artifact") {
      const target = notebook(args);
      const index = target ? target.artifacts.findIndex((artifact) => artifact.id === args.artifact_id) : -1;
      if (index < 0) return toolError("artifact_not_found");
      target.artifacts.splice(index, 1);
      return toolOk({ notebook_id: target.id, artifact_id: args.artifact_id, deleted: true });
    }
    if (name === "list_notebook_artifacts") {
      // Reading the list is how time passes for items still being generated.
      for (const artifact of notebook(args)?.artifacts || []) {
        if (artifact.lifecycle === "generating" && ++artifact.checks >= state.artifactChecksBeforeReady) artifact.lifecycle = state.failGeneration ? "failed" : "ready";
      }
    }
    if (name === "list_notebooks" || name === "list_notebook_sources" || name === "list_notebook_notes" || name === "list_notebook_artifacts") {
      const all = name === "list_notebooks"
        ? (state.notebooks[args.auth_user_id] || []).map((item) => ({ id: item.id, title: item.title, emoji: item.emoji, source_count: item.sources.length }))
        : name === "list_notebook_notes"
          ? (notebook(args)?.notes || []).map((item) => ({ id: item.id, notebook_id: args.notebook_id, title: item.title }))
          : name === "list_notebook_artifacts"
            ? (notebook(args)?.artifacts || []).map((item) => ({ id: item.id, title: item.title, type_code: 1, kind: ["audio", "video"].includes(item.kind) ? item.kind + "_overview" : item.kind, created_at_seconds: item.created, lifecycle: item.lifecycle, is_generating: item.lifecycle === "generating", is_ready: item.lifecycle === "ready", source_ids: [] }))
            // Like Gemini Notebook, the source list also holds the notebook's notes.
            : [...(notebook(args)?.sources || []).map((item) => ({ id: item.id, title: item.title, source_status: "ready", item_kind: "source", type: item.type || (item.url ? "URL" : item.file ? "PDF" : "TEXT") })), ...(notebook(args)?.notes || []).map((item) => ({ id: item.id, title: item.title, source_status: "ready", item_kind: "note", type: "NOTE" }))];
      if (name !== "list_notebooks" && !notebook(args)) return toolError("notebook_not_found");
      const start = args.cursor ? Number(args.cursor.replace("page_", "")) : 0;
      const size = Math.min(args.limit || 200, state.pageSize);
      const result = { items: all.slice(start, start + size) };
      if (start + size < all.length) result.next_cursor = "page_" + (start + size);
      return toolOk(result);
    }
    if (name === "get_last_notebook_chat") {
      const target = notebook(args);
      if (!target) return toolError("notebook_not_found");
      const chat = state.chats[target.id];
      if (!chat) return toolOk({ turns: [] });
      // Oldest first, like the real server.
      const start = args.cursor ? Number(args.cursor.replace("turn_", "")) : 0;
      const size = Math.min(args.limit || 50, state.chatPageSize);
      const result = { conversation_id: chat.conversation_id, turns: chat.turns.slice(start, start + size) };
      if (start + size < chat.turns.length) result.next_cursor = "turn_" + (start + size);
      return toolOk(result);
    }
    if (name === "delete_source") {
      const target = notebook(args);
      const index = target ? target.sources.findIndex((source) => source.id === args.source_id) : -1;
      if (index < 0) return toolError("source_not_found");
      target.sources.splice(index, 1);
      return toolOk({ notebook_id: target.id, source_id: args.source_id, deleted: true });
    }
    if (UPLOAD_NAMES[name]) {
      if (!UPLOAD_NAMES[name].test(args.filename || "")) return toolError("invalid_arguments");
      const mime = name === "prepare_pdf_source_upload" ? "application/pdf" : name === "prepare_epub_source_upload" ? "application/epub+zip" : "application/octet-stream";
      const resourceId = token("exp_");
      state.uploads[resourceId] = { filename: args.filename, authorization: "Bearer " + token("upload_capability_"), bytes: null, mime };
      return toolOk({
        resource_id: resourceId,
        method: "PUT",
        upload_url: origin + "/upload/" + resourceId,
        required_headers: {
          Authorization: state.uploads[resourceId].authorization,
          "Content-Type": mime,
          "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(args.filename),
        },
        upload_expires_at_unix_ms: Date.now() + 600000,
        max_bytes: 268435456,
        expected_mime_type: mime,
        filename: args.filename,
      });
    }
    return toolError("tools_unavailable");
  };

  // What a task tool does when it completes. Returns the tool result (success or error).
  const finishTask = (name, args) => {
    if (!state.extensionConnected) return { failed: "extension_disconnected" };
    if (name === "create_notebook") {
      const created = { id: "nb-new-" + nextId++, title: args.title, emoji: "", sources: [], notes: [], artifacts: [] };
      (state.notebooks[args.auth_user_id] ??= []).push(created);
      return { result: toolOk({ item: { notebook_id: created.id, title: created.title } }) };
    }
    const target = notebook(args);
    if (!target) return { failed: "notebook_not_found" };
    if (GENERATORS[name]) {
      // Like the real server: only sources can be named, a note's id is not found.
      const ready = new Set(target.sources.map((item) => item.id));
      if (args.source_ids.some((id) => !ready.has(id))) return { failed: "source_not_found" };
      const artifact = { id: "art-" + nextId++, title: GENERATORS[name].kind.replace("_", " ") + " " + nextId, kind: GENERATORS[name].kind, lifecycle: "generating", checks: 0, request: args };
      target.artifacts.push(artifact);
      return { result: toolOk({ artifact_id: artifact.id, status: "generating" }) };
    }
    if (name === "export_artifact") {
      const artifact = target.artifacts.find((candidate) => candidate.id === args.artifact_id);
      if (!artifact) return { failed: "artifact_not_found" };
      if (artifact.kind !== args.artifact_kind) return { failed: "artifact_kind_mismatch" };
      if (artifact.lifecycle !== "ready") return { failed: "artifact_not_ready" };
      const content = exportedContent(artifact);
      const resourceId = token("exp_");
      state.exports[resourceId] = { filename: artifact.title + "." + (args.format === "json" ? "json" : content.extension), mime: content.mime, bytes: content.bytes };
      return { result: toolOk({ resource_id: resourceId, filename: state.exports[resourceId].filename, mime_type: content.mime, byte_size: content.bytes.length, sha256: "0".repeat(64), delivery: "resource", resource_expires_at_unix_ms: Date.now() + 900000 }) };
    }
    if (name === "add_pdf_source" || name === "add_epub_source") {
      const upload = state.uploads[args.resource_id];
      if (!upload || upload.bytes === null) return { failed: "resource_not_ready" };
      const ids = [];
      for (let part = 1; part <= state.documentParts; part++) {
        const source = { id: "src-" + nextId++, title: upload.filename + (state.documentParts > 1 ? " (part " + part + ")" : ""), file: true, size: upload.bytes.length };
        target.sources.push(source);
        ids.push(source.id);
      }
      return { result: toolOk({ notebook_id: target.id, resource_id: args.resource_id, filename: upload.filename, source_ids: ids, part_count: ids.length, created_source_count: ids.length, failed_part_count: 0, split: ids.length > 1, complete: true, limit_reached: false }) };
    }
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
      const source = { id: "src-" + nextId++, title: upload.filename, content: upload.bytes.toString("utf8"), file: true, size: upload.bytes.length };
      target.sources.push(source);
      return { result: toolOk({ notebook_id: target.id, resource_id: args.resource_id, filename: upload.filename, source_id: source.id, status: "added" }) };
    }
    // Like the real server: only sources can be named, a note's id is not found.
    const known = new Set(target.sources.map((item) => item.id));
    if (args.source_ids && args.source_ids.some((id) => !known.has(id))) return { failed: "source_not_found" };
    const first = target.sources.find((source) => !args.source_ids || args.source_ids.includes(source.id));
    const answer = "Answer to: " + args.question + (first ? " [1]" : "") + ". It rests on the notebook.";
    state.questions.push({ notebook_id: target.id, question: args.question, conversation_id: args.conversation_id || null, source_ids: args.source_ids || null });
    // Every answer joins the conversation it names; a question without one starts the notebook's new latest chat.
    const remember = (data) => {
      const chat = state.chats[target.id];
      if (!chat || chat.conversation_id !== data.conversation_id) state.chats[target.id] = { conversation_id: data.conversation_id, turns: [] };
      state.chats[target.id].turns.push({ question: data.question, answer: data.answer, citations: data.citations, citation_mappings: data.citation_mappings });
      return data;
    };
    const prepared = state.answers[args.question];
    if (prepared) {
      const citations = prepared.citations.map((citation, index) => ({ index, citation_number: index + 1, source_ids: target.sources.filter((source) => source.title === citation.source).map((source) => source.id), source_start: 0, source_end: citation.text.length, source_text: citation.text, answer_ranges: [] }));
      return {
        result: toolOk(remember({ notebook_id: target.id, question: args.question, answer: prepared.answer, conversation_id: args.conversation_id || "conv-" + nextId++, stream_id: null, is_follow_up: !!args.conversation_id, source_ids: citations.flatMap((citation) => citation.source_ids), citations, citation_mappings: [] })),
      };
    }
    return {
      // The real server's shape: the data itself as structuredContent.
      result: toolOk(remember({
        notebook_id: target.id,
        question: args.question,
        answer,
        conversation_id: args.conversation_id || "conv-" + nextId++,
        stream_id: null,
        is_follow_up: !!args.conversation_id,
        source_ids: first ? [first.id] : [],
        citations: first ? [{ index: 0, citation_number: 1, source_ids: [first.id], source_start: 0, source_end: 10, source_text: "quoted text", answer_ranges: [] }] : [],
        citation_mappings: first ? [{ answer_start: 0, answer_end: answer.indexOf("."), citation_indexes: [0], citation_numbers: [1] }] : [],
      })),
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
    state.calls[params.name] = (state.calls[params.name] || 0) + 1;
    const args = params.arguments || {};
    if (state.planLimitReached && !["extension_status", "list_notebook_users"].includes(params.name)) {
      return rpcJson(res, message.id, { isError: true, content: [{ type: "text", text: "The ExtendLM plan's limit of 500 MCP actions this month has been reached. It resets on January 1. Upgrade ExtendLM or add the MCP add-on to continue." }] });
    }
    if (!TASK_TOOLS.has(params.name)) return rpcStream(res, message.id, runTool(params.name, args));

    if (!meta[META_CAPABILITIES].extensions || !meta[META_CAPABILITIES].extensions[TASKS_EXTENSION]) return rpcError(res, 200, message.id, -32602, "This fake only runs task tools as tasks");
    if (GENERATORS[params.name]) {
      const missing = GENERATORS[params.name].required.filter((key) => typeof args[key] !== "string" || !args[key].trim());
      if (missing.length === 0 && GENERATORS[params.name].valid && !GENERATORS[params.name].valid(args)) missing.push("options");
      const sourcesGiven = Array.isArray(args.source_ids) && args.source_ids.length > 0;
      if (missing.length > 0 || !sourcesGiven || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(args.language || "") || (args.prompt !== undefined && !/\S/.test(args.prompt))) return rpcStream(res, message.id, toolError("invalid_arguments"));
    }
    if (params.name === "create_notebook" && (!args.title || args.title.length > 250)) return rpcStream(res, message.id, toolError("invalid_arguments"));
    if (!KEYLESS_TASKS.has(params.name)) {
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
          if (!upload || req.headers.authorization !== upload.authorization || req.headers["content-type"] !== upload.mime || !(req.headers["content-disposition"] || "").startsWith("attachment;")) return send(res, 403, "Upload refused");
          upload.bytes = body;
          return send(res, 201, {});
        }
        if (url.pathname.startsWith("/download/") && req.method === "GET") {
          const exported = state.exports[url.pathname.slice("/download/".length)];
          if (!exported) return send(res, 404, "Not found");
          const reply = () => {
            res.writeHead(200, { "Content-Type": exported.mime, "Content-Length": exported.bytes.length });
            res.end(exported.bytes);
          };
          return state.downloadDelayMs ? void setTimeout(reply, state.downloadDelayMs) : reply();
        }
        if (url.pathname === "/ext/obsidian-studio.json" && req.method === "GET") {
          state.studioConfigReads += 1;
          if (state.studioConfig === null || state.studioConfig === undefined) return send(res, 404, { error: "not_found" });
          if (typeof state.studioConfig === "string") { res.writeHead(200, { "content-type": "text/html" }); return void res.end(state.studioConfig); }
          return send(res, 200, state.studioConfig);
        }
        if (url.pathname === "/__state") return send(res, 200, { ...state, exports: undefined, tasks: undefined, idempotency: undefined, uploads: Object.fromEntries(Object.entries(state.uploads).map(([id, upload]) => [id, { filename: upload.filename, size: upload.bytes ? upload.bytes.length : null }])) });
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
