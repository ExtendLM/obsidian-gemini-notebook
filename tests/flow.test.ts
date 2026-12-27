// The whole path against the fake server: sign in, list, send, ask, and the ways the server says no.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { citationLines } from "../src/answerText";
import { ExtendLMApi, type NotebookTarget } from "../src/mcp/api";
import { McpClient } from "../src/mcp/client";
import { McpError } from "../src/mcp/errors";
import type { HttpSend } from "../src/mcp/http";
import { randomToken } from "../src/mcp/pkce";
import { Session, type SessionStore, type StoredSession } from "../src/mcp/session";
import { startSignIn } from "../src/signIn";
import { approve, startFakeServer, type FakeServer } from "./fakeServer.mjs";

const fetchHttp: HttpSend = async (request) => {
  const headers: Record<string, string> = { ...(request.headers ?? {}) };
  if (request.contentType) headers["Content-Type"] = request.contentType;
  const response = await fetch(request.url, { method: request.method, headers, body: request.body });
  const seen: Record<string, string> = {};
  response.headers.forEach((value, key) => (seen[key.toLowerCase()] = value));
  return { status: response.status, headers: seen, text: await response.text() };
};

const ALL_SCOPES = "notebooks:read sources:read sources:write notes:read notes:write chat:read chat:write exports:create exports:download tasks:read tasks:write";
const pageText = { done: "Signed in", refused: "Not approved" };

class MemoryStore implements SessionStore {
  saved: StoredSession | null = null;
  load(): StoredSession | null {
    return this.saved;
  }
  save(session: StoredSession | null): void {
    this.saved = session;
  }
}

let server: FakeServer;
let store: MemoryStore;
let clock: number;

const signIn = async (scope = ALL_SCOPES): Promise<{ session: Session; api: ExtendLMApi; statuses: string[] }> => {
  const flow = await startSignIn(fetchHttp, { resourceUrl: server.resource, clientName: "Test", scope, pageText });
  const browser = await approve(flow.url);
  expect(browser.page).toContain("Signed in");
  const session = new Session(fetchHttp, store, server.resource, () => clock);
  session.adopt(await flow.finished);
  const client = new McpClient(fetchHttp, server.resource, session, async () => undefined, () => clock);
  return { session, api: new ExtendLMApi(client, fetchHttp, () => randomToken(18)), statuses: [] };
};

const research: NotebookTarget = { extensionConnection: "conn_fake_browser_0001", authUserId: "0", notebookId: "nb-research" };

const failure = async (work: Promise<unknown>): Promise<McpError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error("expected a failure");
};

beforeEach(async () => {
  server = await startFakeServer();
  store = new MemoryStore();
  clock = Date.now();
});

afterEach(async () => {
  await server.close();
});

describe("signing in", () => {
  it("registers, approves and stores a session for this server", async () => {
    const { session } = await signIn();
    expect(session.isSignedIn()).toBe(true);
    expect(store.saved?.resource).toBe(server.resource);
    expect(store.saved?.clientId).toMatch(/^mcp_client_/);
    expect(server.state.counters.registrations).toBe(1);
  });

  it("reports a refusal", async () => {
    server.state.approve = false;
    const flow = await startSignIn(fetchHttp, { resourceUrl: server.resource, clientName: "Test", scope: ALL_SCOPES, pageText });
    const browser = await approve(flow.url);
    expect(browser.page).toContain("Not approved");
    expect((await failure(flow.finished)).kind).toBe("cancelled");
  });

  it("can be cancelled", async () => {
    const flow = await startSignIn(fetchHttp, { resourceUrl: server.resource, clientName: "Test", scope: ALL_SCOPES, pageText });
    flow.cancel();
    expect((await failure(flow.finished)).kind).toBe("cancelled");
  });

  it("never offers a stored session to another server", () => {
    store.saved = { resource: "https://elsewhere.example/mcp", issuer: "https://elsewhere.example", tokenEndpoint: "https://elsewhere.example/token", clientId: "c", accessToken: "a", refreshToken: "r", expiresAt: clock + 1e7, scope: "" };
    expect(new Session(fetchHttp, store, server.resource).isSignedIn()).toBe(false);
  });
});

describe("reading", () => {
  it("lists accounts, keeping account 0", async () => {
    const { api } = await signIn();
    expect(await api.extensionConnected()).toBe(true);
    const accounts = await api.accounts();
    expect(accounts.map((account) => account.authUserId)).toEqual(["0", "1"]);
    expect(accounts[0]).toMatchObject({ email: "first@example.com", isSelected: true, extensionConnection: research.extensionConnection });
  });

  it("lists every page of notebooks", async () => {
    const { api } = await signIn();
    const notebooks = await api.notebooks(research);
    expect(notebooks.map((notebook) => notebook.title)).toEqual(["Research", "Journal", "Recipes"]);
    expect(notebooks[0]).toMatchObject({ id: "nb-research", emoji: "🔬", sourceCount: 1 });
  });
});

describe("sending", () => {
  it("adds a note as a text source through a task", async () => {
    const { api } = await signIn();
    const statuses: string[] = [];
    const added = await api.addTextSource(research, "My note", "Some text", { onStatus: (message) => statuses.push(message) });
    expect(added.title).toBe("My note");
    expect(server.state.notebooks["0"][0].sources.at(-1)).toMatchObject({ id: added.sourceId, title: "My note", content: "Some text" });
    expect(statuses).toContain("Queued");
    expect(server.state.counters.taskPolls).toBeGreaterThan(0);
  });

  it("uploads a long note as a file", async () => {
    const { api } = await signIn();
    const body = "x".repeat(150_000);
    const added = await api.addFileSource(research, "Long note.md", new TextEncoder().encode(body).buffer);
    const stored = server.state.notebooks["0"][0].sources.at(-1)!;
    expect(stored).toMatchObject({ id: added.sourceId, title: "Long note.md", file: true });
    expect(stored.content?.length).toBe(150_000);
  });

  it("can be cancelled while the task runs", async () => {
    const { api } = await signIn();
    server.state.pollsBeforeDone = 1000;
    const abort = new AbortController();
    const work = api.addTextSource(research, "Slow", "text", { signal: abort.signal, onStatus: () => abort.abort() });
    expect((await failure(work)).kind).toBe("cancelled");
  });
});

describe("asking", () => {
  it("returns the answer with its citations", async () => {
    const { api } = await signIn();
    const answer = await api.ask(research, "What is this about?", undefined);
    expect(answer.text).toContain("What is this about?");
    expect(answer.conversationId).toMatch(/^conv-/);
    expect(answer.text).toBe("Answer to: What is this about? [1]. It rests on the notebook.");
    expect(answer.citations).toEqual([{ number: 1, sourceIds: ["src-1"], text: "quoted text" }]);
    expect(citationLines(answer, await api.sourceTitles(research))).toEqual(["[1] Existing paper"]);
    await api.ask(research, "And then?", answer.conversationId);
    expect(server.state.questions[1]).toMatchObject({ question: "And then?", conversation_id: answer.conversationId });
  });
});

describe("tokens", () => {
  it("refreshes shortly before expiry, once for parallel calls", async () => {
    const { api } = await signIn();
    clock += 18000 * 1000 - 30_000;
    await Promise.all([api.accounts(), api.accounts(), api.extensionConnected()]);
    expect(server.state.counters.refreshes).toBe(1);
    expect(store.saved?.refreshToken).toMatch(/^rt_/);
  });

  it("refreshes and retries when the server rejects the access token", async () => {
    const { api } = await signIn();
    for (const grant of Object.values(server.state.grants)) grant.accessExpiresAt = 0;
    expect((await api.accounts()).length).toBe(2);
    expect(server.state.counters.refreshes).toBe(1);
  });

  it("asks to sign in again when the grant is gone", async () => {
    const { api, session } = await signIn();
    for (const grant of Object.values(server.state.grants)) {
      grant.accessExpiresAt = 0;
      grant.revoked = true;
    }
    expect((await failure(api.accounts())).kind).toBe("sign_in_required");
    expect(session.isSignedIn()).toBe(false);
    expect(store.saved).toBeNull();
  });

  it("revokes the grant on sign-out", async () => {
    const { session } = await signIn();
    await session.signOut();
    expect(Object.values(server.state.grants).every((grant) => grant.revoked)).toBe(true);
    expect(store.saved).toBeNull();
  });
});

describe("refusals", () => {
  it("names the access that is missing", async () => {
    const { api } = await signIn("notebooks:read");
    const error = await failure(api.addTextSource(research, "t", "c"));
    expect(error.kind).toBe("more_access_required");
    expect(error.detail.scope).toContain("sources:write");
  });

  it("reports a disconnected extension", async () => {
    const { api } = await signIn();
    server.state.extensionConnected = false;
    expect(await api.extensionConnected()).toBe(false);
    expect(await api.accounts()).toEqual([]);
    const listing = await failure(api.notebooks(research));
    expect(listing).toMatchObject({ kind: "tool", detail: { code: "extension_disconnected" } });
    const sending = await failure(api.addTextSource(research, "t", "c"));
    expect(sending).toMatchObject({ kind: "tool", detail: { code: "extension_disconnected" } });
  });

  it("passes on the plan limit notice", async () => {
    const { api } = await signIn();
    server.state.planLimitReached = true;
    const error = await failure(api.notebooks(research));
    expect(error.kind).toBe("plan_limit");
    expect(error.message).toContain("500 MCP actions");
  });
});
