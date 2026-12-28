import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LinkedNotes, staleNote, type NoteFiles } from "../src/linkedNotes";
import type { ExtendLMApi, NotebookTarget } from "../src/mcp/api";
import { freePath, safeFileName } from "../src/studio";
import { linkedPath, NoteSync, type SentMap } from "../src/sync";
import { startFakeServer, type FakeServer } from "./fakeServer.mjs";
import { signedInApi } from "./helpers";

const target: NotebookTarget = { extensionConnection: "conn_fake_browser_0001", authUserId: "0", notebookId: "nb-journal" };
const path = "Local/Title.md";
const remote = () => server.state.notebooks["0"][1].notes[0];
let server: FakeServer;
let api: ExtendLMApi;
let links: LinkedNotes;
let records: SentMap;
let vault: Map<string, string>;
let sender: NoteSync;

const files: NoteFiles = {
  async read(path) {
    const content = vault.get(path);
    return content === undefined ? null : { content, mtime: 10 };
  },
  async create(folder, title, content) {
    const path = freePath({ exists: (path) => vault.has(path) }, folder, safeFileName(title), "md");
    vault.set(path, content);
    return { path, mtime: 10 };
  },
  async replace(path, expected, content) {
    if (vault.get(path) !== expected) throw staleNote();
    vault.set(path, content);
    return 20;
  },
};

beforeEach(async () => {
  server = await startFakeServer();
  api = await signedInApi(server);
  vault = new Map();
  records = {};
  links = new LinkedNotes(api, records, files, async () => undefined);
  sender = new NoteSync(api, {}, records, {}, async () => undefined);
  await api.createNote(target, "Title", "Shared version");
});
afterEach(async () => server.close());

describe("linked notebook notes", () => {
  it("reads every page, preserves a local namesake and skips already linked ids", async () => {
    server.state.notePageSize = 3;
    vault.set(path, "Unrelated");
    const [note] = await links.available(target);
    expect(await links.importNote(target, note.id, "Local")).toBe("Local/Title 2.md");
    expect(await links.importNote(target, note.id, "Elsewhere")).toBe("Local/Title 2.md");
    expect(vault.get(path)).toBe("Unrelated");
    expect(vault.get("Local/Title 2.md")).toBe("Shared version");
    expect(await links.available(target)).toEqual([]);
    expect(await links.preview(target)).toEqual([]);
  });

  it("does not write a partial snapshot if pagination exceeds the bound", async () => {
    server.state.notePageSize = 1;
    remote().content = "a".repeat(51);
    await expect(links.importNote(target, remote().id, "Local")).rejects.toMatchObject({ kind: "protocol" });
    expect(vault.size).toBe(0);
    expect(records).toEqual({});
  });

  it("pushes only public text, pulls later remote changes and backs up the unmodified Markdown", async () => {
    await links.importNote(target, remote().id, "Local");
    const edited = "Private %% comment %% and [[My note|alias]]";
    vault.set(path, edited);
    const [push] = await links.preview(target);
    expect(push.state).toBe("push");
    await links.apply(target, push, "push");
    expect(remote().content).toBe("Private  and alias");
    expect(await links.preview(target)).toEqual([]);
    remote().content = "Edited in the browser";
    const [pull] = await links.preview(target);
    expect(pull.state).toBe("pull");
    await links.apply(target, pull, "pull");
    expect(vault.get(path)).toBe(remote().content);
    expect(vault.get("ExtendLM backups/Title.md")).toBe(edited);
    expect(await links.preview(target)).toEqual([]);
  });

  it.each(["push", "pull"] as const)("preserves the other version on explicit conflict resolution by %s", async (direction) => {
    await links.importNote(target, remote().id, "Local");
    remote().content = "Online";
    vault.set(path, "Offline");
    const [change] = await links.preview(target);
    expect(change.state).toBe("conflict");
    expect(vault.size).toBe(1);
    expect(remote().content).toBe("Online");
    await links.apply(target, change, direction);
    expect(remote().content).toBe(direction === "push" ? "Offline" : "Online");
    expect(vault.get(path)).toBe(remote().content);
    expect(vault.get("ExtendLM backups/Title.md")).toBe(direction === "push" ? "Online" : "Offline");
    expect(await links.preview(target)).toEqual([]);
  });

  it("does not overwrite an edit made since review on either side", async () => {
    await links.importNote(target, remote().id, "Local");
    vault.set(path, "New");
    const [push] = await links.preview(target);
    remote().content = "Even newer";
    await expect(links.apply(target, push, "push")).rejects.toMatchObject({ detail: { code: "note_stale" } });
    const [conflict] = await links.preview(target);
    vault.set(path, "New draft");
    await expect(links.apply(target, conflict, "pull")).rejects.toMatchObject({ detail: { code: "note_stale" } });
    expect(remote().content).toBe("Even newer");
    expect(vault.get(path)).toBe("New draft");
  });

  it("blocks one-way overwrite of a remotely changed note", async () => {
    await links.importNote(target, remote().id, "Local");
    remote().content = "Online edit";
    const report = await sender.send(target, [{ title: "Title", path, mtime: 30, read: async () => "Local edit" }], { kind: "note" });
    expect(report.failed[0].error).toMatchObject({ detail: { code: "note_conflict" } });
    expect(remote().content).toBe("Online edit");
  });

  it("syncs an empty native note without substituting its file name", async () => {
    await links.importNote(target, remote().id, "Local");
    vault.set(path, "");
    const [push] = await links.preview(target);
    await links.apply(target, push, "push");
    expect(remote().content).toBe("");
    expect(await links.preview(target)).toEqual([]);
  });

  it("treats divergent pre-upgrade records as conflicts and never propagates deletion", async () => {
    records[target.notebookId] = { [path]: { id: remote().id, mtime: 10 } };
    vault.set(path, "Original");
    expect((await links.preview(target))[0].state).toBe("conflict");
    vault.set(path, remote().content);
    expect(await links.preview(target)).toEqual([]);
    remote().content = "Updated";
    expect((await links.preview(target))[0].state).toBe("pull");
    server.state.notebooks["0"][1].notes.length = 0;
    expect((await links.preview(target))[0].state).toBe("missing");
    expect(vault.get(path)).toBe("Shared version");
  });

  it("resolves citation ids by notebook and split part, following file moves", () => {
    records[target.notebookId] = { [path]: { id: "first", parts: ["second"], mtime: 1 } };
    expect(linkedPath(records, "other", "second")).toBeUndefined();
    expect(linkedPath(records, target.notebookId, "second")).toBe(path);
    sender.renamed(path, "Moved.md");
    expect(linkedPath(records, target.notebookId, "first")).toBe("Moved.md");
    sender.deleted("Moved.md");
    expect(linkedPath(records, target.notebookId, "first")).toBeUndefined();
  });
});
