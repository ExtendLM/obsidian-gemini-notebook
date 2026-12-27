// Sending notes against the fake server: new, unchanged, changed, removed remotely, long, and stopping early.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { normalizeMath } from "../src/mathText";
import { ExtendLMApi, type NotebookTarget } from "../src/mcp/api";
import { McpClient } from "../src/mcp/client";
import type { HttpSend } from "../src/mcp/http";
import { randomToken } from "../src/mcp/pkce";
import { Session, type StoredSession } from "../src/mcp/session";
import { startSignIn } from "../src/signIn";
import { NoteSync, type NoteItem, type RecentMap, type SentMap } from "../src/sync";
import { approve, startFakeServer, type FakeServer } from "./fakeServer.mjs";

const fetchHttp: HttpSend = async (request) => {
  const headers: Record<string, string> = { ...(request.headers ?? {}) };
  if (request.contentType) headers["Content-Type"] = request.contentType;
  const response = await fetch(request.url, { method: request.method, headers, body: request.body });
  const seen: Record<string, string> = {};
  response.headers.forEach((value, key) => (seen[key.toLowerCase()] = value));
  return { status: response.status, headers: seen, text: await response.text() };
};

const SCOPES = "notebooks:read sources:read sources:write chat:read chat:write exports:create exports:download tasks:read tasks:write";
const journal: NotebookTarget = { extensionConnection: "conn_fake_browser_0001", authUserId: "0", notebookId: "nb-journal" };

let server: FakeServer;
let sent: SentMap;
let recent: RecentMap;
let saves: number;
let sync: NoteSync;

const note = (path: string, content: string, mtime: number): NoteItem => ({ path, title: path.replace(/\.md$/, "").split("/").pop()!, mtime, read: async () => content });
const sources = (): { id: string; title: string; content?: string; file?: boolean }[] => server.state.notebooks["0"][1].sources;

beforeEach(async () => {
  server = await startFakeServer();
  let saved: StoredSession | null = null;
  const flow = await startSignIn(fetchHttp, { resourceUrl: server.resource, clientName: "Test", scope: SCOPES, pageText: { done: "ok", refused: "no" } });
  await approve(flow.url);
  const session = new Session(fetchHttp, { load: () => saved, save: (next) => void (saved = next) }, server.resource);
  session.adopt(await flow.finished);
  const api = new ExtendLMApi(new McpClient(fetchHttp, server.resource, session, async () => undefined), fetchHttp, () => randomToken(18));
  sent = {};
  recent = {};
  saves = 0;
  sync = new NoteSync(api, sent, recent, async () => void saves++);
});

afterEach(async () => {
  await server.close();
});

describe("sending notes", () => {
  it("adds new notes and remembers their sources", async () => {
    const progress: string[] = [];
    const report = await sync.send(journal, [note("a/One.md", "First [[Other|link]]", 100), note("Two.md", "Second", 100)], {
      onProgress: (index, total, title) => progress.push(index + "/" + total + " " + title),
    });
    expect(report).toMatchObject({ added: 2, updated: 0, unchanged: 0, failed: [] });
    expect(progress).toEqual(["1/2 One", "2/2 Two"]);
    expect(sources().map((source) => [source.title, source.content])).toEqual([["One", "First link"], ["Two", "Second"]]);
    expect(sent["nb-journal"]["a/One.md"]).toEqual({ sourceId: sources()[0].id, mtime: 100 });
    expect(saves).toBe(2);
  });

  it("does not send an unchanged note again", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    const calls = server.state.counters.toolCalls;
    const report = await sync.send(journal, [note("One.md", "First", 100)]);
    expect(report).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    expect(sources().length).toBe(1);
    // Only the source list was read.
    expect(server.state.counters.toolCalls).toBe(calls + 1);
  });

  it("replaces the source of a changed note", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    const oldId = sources()[0].id;
    const report = await sync.send(journal, [note("One.md", "First, edited", 200)]);
    expect(report).toMatchObject({ added: 0, updated: 1, unchanged: 0 });
    expect(sources().map((source) => source.content)).toEqual(["First, edited"]);
    expect(sources()[0].id).not.toBe(oldId);
    expect(sent["nb-journal"]["One.md"].mtime).toBe(200);
  });

  // The extension answers a repeated title and text from memory for a while; the fake server does the same.
  it("sends again, for real, when the source was removed in the notebook", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    const goneId = sources()[0].id;
    sources().length = 0;
    const report = await sync.send(journal, [note("One.md", "First", 100)]);
    expect(report).toMatchObject({ added: 1, updated: 0, unchanged: 0, failed: [] });
    expect(sources().map((source) => source.content?.trim())).toEqual(["First"]);
    expect(sources()[0].id).not.toBe(goneId);
    expect(sent["nb-journal"]["One.md"].sourceId).toBe(sources()[0].id);
  });

  it("keeps the source when the note was saved again without a change", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    const id = sources()[0].id;
    const report = await sync.send(journal, [note("One.md", "First", 200)]);
    expect(report).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    expect(sources().map((source) => source.id)).toEqual([id]);
    expect(sent["nb-journal"]["One.md"]).toEqual({ sourceId: id, mtime: 200 });
  });

  it("gives a note that was changed back a real source", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    await sync.send(journal, [note("One.md", "Second", 200)]);
    const report = await sync.send(journal, [note("One.md", "First", 300)]);
    expect(report).toMatchObject({ added: 0, updated: 1, unchanged: 0, failed: [] });
    expect(sources().map((source) => source.content?.trim())).toEqual(["First"]);
    expect(sent["nb-journal"]["One.md"].sourceId).toBe(sources()[0].id);
  });

  it("does not delete the source on a forced resend of the same text", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    const id = sources()[0].id;
    const report = await sync.send(journal, [note("One.md", "First", 100)], { force: true });
    expect(report).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    expect(sources().map((source) => source.id)).toEqual([id]);
  });

  it("adds a selection again when its earlier source is gone", async () => {
    const first = await sync.addSource(journal, "Note (selection)", "Some lines");
    expect(await sync.addSource(journal, "Note (selection)", "Some lines")).toBe(first);
    sources().length = 0;
    const second = await sync.addSource(journal, "Note (selection)", "Some lines");
    expect(second).not.toBe(first);
    expect(sources().map((source) => source.id)).toEqual([second]);
  });

  it("uploads a very long note as a file", async () => {
    const report = await sync.send(journal, [note("Long: a/b.md", "y".repeat(120_000), 1)]);
    expect(report.added).toBe(1);
    expect(sources()[0]).toMatchObject({ file: true });
    expect(sources()[0].title.endsWith(".md")).toBe(true);
  });

  it("stops at a problem every note would hit, keeping what was sent", async () => {
    await sync.send(journal, [note("One.md", "First", 100)]);
    server.state.extensionConnected = false;
    const report = await sync.send(journal, [note("Two.md", "Second", 100), note("Three.md", "Third", 100)]);
    expect(report.stoppedBy?.detail.code).toBe("extension_disconnected");
    expect(report).toMatchObject({ added: 0, failed: [] });
    expect(Object.keys(sent["nb-journal"])).toEqual(["One.md"]);
  });

  it("follows renames and deletions", () => {
    sent["nb-journal"] = { "Old.md": { sourceId: "s1", mtime: 1 } };
    expect(sync.renamed("Old.md", "New.md")).toBe(true);
    expect(sent["nb-journal"]).toEqual({ "New.md": { sourceId: "s1", mtime: 1 } });
    expect(sync.renamed("Missing.md", "X.md")).toBe(false);
    expect(sync.deleted("New.md")).toBe(true);
    expect(sent["nb-journal"]).toEqual({});
  });
});

describe("maths in answers", () => {
  it("rewrites the delimiters Obsidian does not render", () => {
    expect(normalizeMath("Inline \\(a^2\\) and block \\[ x = 1 \\] done")).toBe("Inline $a^2$ and block \n$$\nx = 1\n$$\n done");
  });

  it("leaves code alone", () => {
    const fenced = "Text \\(a\\)\n```\nprint(\"\\(keep\\)\")\n```\nafter `\\(code\\)` \\(b\\)";
    expect(normalizeMath(fenced)).toBe("Text $a$\n```\nprint(\"\\(keep\\)\")\n```\nafter `\\(code\\)` $b$");
  });
});
