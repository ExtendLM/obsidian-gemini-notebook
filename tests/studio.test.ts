// Against the fake server: new notebooks, files as sources, questions limited to chosen sources, and Studio
// items from start to the file in the vault.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExtendLMApi, NotebookTarget } from "../src/mcp/api";
import { McpError } from "../src/mcp/errors";
import { mindMapToCanvas, mindMapToMarkdown, readMindMap } from "../src/mindMap";
import { readSettings } from "../src/settings";
import { safeFileName, StudioTracker, type StudioJob, type VaultFiles } from "../src/studio";
import { readStudioDownloads, renameDownloads, type StudioDownload } from "../src/studioDownloads";
import { missingText, optionDefault, optionValues, requestOptions, shownOptions, STUDIO_KINDS, STUDIO_SAVE_FORMATS } from "../src/studioKinds";
import { NoteSync, type SentMap } from "../src/sync";
import { startFakeServer, type FakeServer } from "./fakeServer.mjs";
import { signedInApi } from "./helpers";

const research: NotebookTarget = { extensionConnection: "conn_fake_browser_0001", authUserId: "0", notebookId: "nb-research" };
const journal: NotebookTarget = { ...research, notebookId: "nb-journal" };

class MemoryVault implements VaultFiles {
  folders = new Set<string>();
  texts = new Map<string, string>();
  binaries = new Map<string, Uint8Array>();
  exists(path: string): boolean {
    return this.texts.has(path) || this.binaries.has(path);
  }
  async ensureFolder(path: string): Promise<void> {
    this.folders.add(path);
  }
  async writeText(path: string, text: string): Promise<void> {
    this.texts.set(path, text);
  }
  async writeBinary(path: string, bytes: ArrayBuffer): Promise<void> {
    this.binaries.set(path, new Uint8Array(bytes));
  }
}

let server: FakeServer;
let api: ExtendLMApi;
let vault: MemoryVault;
let jobs: StudioJob[];
let changes: string[];
let tracker: StudioTracker;
let downloads: StudioDownload[];

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
const sourcesOf = (index: number): { id: string; title: string }[] => server.state.notebooks["0"][index].sources;

beforeEach(async () => {
  server = await startFakeServer();
  api = await signedInApi(server);
  vault = new MemoryVault();
  jobs = [];
  changes = [];
  downloads = [];
  tracker = new StudioTracker(api, jobs, vault, async () => undefined, async (job) => ({ ...research, notebookId: job.notebookId, authUserId: job.authUserId }), (job) => changes.push(job.status + ":" + (job.path ?? job.error ?? "")), downloads);
});

afterEach(async () => {
  await server.close();
});

describe("notebooks", () => {
  it("creates a notebook for the chosen account", async () => {
    const created = await api.createNotebook({ extensionConnection: research.extensionConnection, authUserId: "1" }, "From the vault");
    expect(created).toMatchObject({ title: "From the vault", sourceCount: 0 });
    expect(server.state.notebooks["1"].map((notebook) => notebook.title)).toEqual(["Work", "From the vault"]);
    expect((await api.notebooks({ extensionConnection: research.extensionConnection, authUserId: "1" })).map((notebook) => notebook.id)).toContain(created.id);
  });
});

describe("files as sources", () => {
  it("uploads a PDF and remembers every part it was split into", async () => {
    server.state.documentParts = 2;
    const sent: SentMap = {};
    const sync = new NoteSync(api, sent, {}, {}, async () => undefined);
    const item = (mtime: number) => ({ path: "Papers/Report.pdf", title: "Report", mtime, read: async () => "", file: { name: "Report.pdf", read: async () => bytes("%PDF-1") } });
    expect(await sync.send(journal, [item(100)])).toMatchObject({ added: 1, failed: [] });
    expect(sourcesOf(1).map((source) => source.title)).toEqual(["Report.pdf (part 1)", "Report.pdf (part 2)"]);
    expect(sent["nb-journal"]["Papers/Report.pdf"].parts?.length).toBe(1);
    const oldIds = sourcesOf(1).map((source) => source.id);
    // A newer file replaces all the old parts.
    const asked: string[][] = [];
    expect(await sync.send(journal, [item(200)], {
      confirmSend: async (replacements) => {
        asked.push([...replacements.keys()]);
        return true;
      },
    })).toMatchObject({ updated: 1 });
    expect(asked).toEqual([oldIds]);
    expect(sourcesOf(1).length).toBe(2);
    expect(sourcesOf(1).some((source) => oldIds.includes(source.id))).toBe(false);
  });

  it("uploads a picture as it is and refuses it as a note", async () => {
    const sync = new NoteSync(api, {}, {}, {}, async () => undefined);
    const item = { path: "img/Chart.png", title: "Chart", mtime: 1, read: async () => "", file: { name: "Chart.png", read: async () => bytes("PNG") } };
    expect(await sync.send(journal, [item])).toMatchObject({ added: 1 });
    expect(sourcesOf(1).map((source) => source.title)).toEqual(["Chart.png"]);
    const asNote = await sync.send(journal, [item], { kind: "note" });
    expect(asNote.failed.map((failure) => (failure.error as McpError).detail.code)).toEqual(["note_needs_text"]);
  });

  it("lists sources and notes with their kind", async () => {
    const noteId = await api.createNote(research, "A note", "text");
    expect(await api.sources(research)).toEqual([
      { id: "src-1", title: "Existing paper", kind: "source", ready: true, failed: false, type: "TEXT" },
      { id: noteId, title: "A note", kind: "note", ready: true, failed: false, type: "NOTE" },
    ]);
  });
});

describe("a source's text", () => {
  it("is read whole across pages, with where it came from", async () => {
    server.state.notebooks["0"][0].sources.push({ id: "src-long", title: "Long page", content: "0123456789".repeat(5), url: "https://example.com/long" });
    server.state.sourcePageSize = 16;
    expect(await api.sourceText(research, "src-long")).toEqual({ title: "Long page", content: "0123456789".repeat(5), url: "https://example.com/long" });
    expect(await api.sourceText(research, "src-1")).toEqual({ title: "Existing paper", content: "Text of Existing paper.", url: undefined });
    await expect(api.sourceText(research, "missing")).rejects.toMatchObject({ detail: { code: "source_not_found" } });
  });
});

describe("the conversation Gemini Notebook holds", () => {
  it("is read oldest first across pages, with its citations, and can be continued", async () => {
    expect(await api.lastChat(research, 30)).toEqual({ conversationId: undefined, turns: [] });
    const first = await api.ask(research, "One?", undefined);
    await api.ask(research, "Two?", first.conversationId);
    await api.ask(research, "Three?", first.conversationId);
    server.state.chatPageSize = 2;
    const chat = await api.lastChat(research, 30);
    expect(chat.conversationId).toBe(first.conversationId);
    expect(chat.turns.map((turn) => turn.question)).toEqual(["One?", "Two?", "Three?"]);
    expect(chat.turns[0].text).toContain("Answer to: One?");
    expect(chat.turns[0].citations).toEqual([{ number: 1, sourceIds: ["src-1"], text: "quoted text" }]);
    // Only the newest turns are kept when the conversation is longer than what the sidebar holds.
    expect((await api.lastChat(research, 2)).turns.map((turn) => turn.question)).toEqual(["Two?", "Three?"]);
    // A question that names the conversation continues it.
    await api.ask(research, "Four?", chat.conversationId);
    expect(server.state.questions.at(-1)?.conversation_id).toBe(first.conversationId);
    expect((await api.lastChat(research, 30)).turns).toHaveLength(4);
  });

  it("is the newest one when a chat was started over, and leaves out a question without an answer", async () => {
    await api.ask(research, "Old chat?", undefined);
    const fresh = await api.ask(research, "New chat?", undefined);
    server.state.chats["nb-research"].turns.push({ question: "Still being answered?", answer: "", citations: [], citation_mappings: [] });
    const chat = await api.lastChat(research, 30);
    expect(chat.conversationId).toBe(fresh.conversationId);
    expect(chat.turns.map((turn) => turn.question)).toEqual(["New chat?"]);
  });
});

describe("questions limited to chosen sources", () => {
  it("passes the selection on and answers from it", async () => {
    const added = await api.addTextSource(research, "Second", "More text");
    const answer = await api.ask(research, "Which one?", undefined, { sourceIds: [added.sourceId] });
    expect(server.state.questions[0].source_ids).toEqual([added.sourceId]);
    expect(answer.citations[0]?.sourceIds).toEqual([added.sourceId]);
    await api.ask(research, "All of them?", undefined);
    expect(server.state.questions[1].source_ids).toBeNull();
  });
});

describe("Studio auto-download", () => {
  const notebook = { id: research.notebookId, authUserId: research.authUserId };
  const enable = (folder = "Studio"): StudioDownload => {
    const entry = { notebookId: notebook.id, authUserId: notebook.authUserId, folder, enabled: true, paths: {} };
    downloads.push(entry);
    return entry;
  };

  it("is opt-in, scoped to a notebook and account, and ignores invalid settings", async () => {
    expect(readSettings(null).studioDownloads).toEqual([]);
    const entry = enable();
    expect(tracker.downloadFor(notebook)).toBe(entry);
    expect(tracker.downloadFor({ ...notebook, authUserId: "1" })).toBeUndefined();
    expect(tracker.downloadFor({ ...notebook, id: "another" })).toBeUndefined();
    expect(readStudioDownloads([null, {}, { ...entry, folder: "../bad" }, { ...entry, enabled: "yes" }, entry])).toEqual([{ ...entry, enabled: false }]);
    entry.enabled = false;
    await tracker.downloadAll(entry);
    expect(server.state.requests.some((request) => request.name === "list_notebook_artifacts")).toBe(false);
  });

  it("gets ready items across pages, keeps edits and catches new items on later scans", async () => {
    const entry = enable();
    server.state.pageSize = 2;
    const artifacts = server.state.notebooks["0"][0].artifacts;
    const report = { id: "r", title: "Report", kind: "report", lifecycle: "ready" };
    const later = { ...report, id: "next", lifecycle: "review" };
    artifacts.push(report, later, { ...report, id: "failed", lifecycle: "failed" }, { ...report, id: "unsupported", kind: "other" });
    vault.texts.set("Studio/Report.md", "unrelated");
    const first = tracker.downloadAll(entry);
    expect(await tracker.downloadAll(entry)).toBeUndefined();
    expect(await first).toEqual({ saved: 2, failed: 0 });
    expect(vault.binaries.has("Studio/Deep dive.m4a")).toBe(true);
    expect(tracker.savedPath(notebook, "r")).toBe("Studio/Report 2.md");
    vault.texts.set("Studio/Report 2.md", "my edits");
    later.lifecycle = "ready";
    expect(await tracker.downloadAll(entry)).toEqual({ saved: 1, failed: 0 });
    expect(vault.texts.get("Studio/Report.md")).toBe("unrelated");
    expect(vault.texts.get("Studio/Report 2.md")).toBe("my edits");
    expect(tracker.savedPath(notebook, "next")).toBe("Studio/Report 3.md");
    expect(await tracker.downloadAll(entry)).toEqual({ saved: 0, failed: 0 });
    expect(jobs).toHaveLength(0);
  });

  it("remembers more than 100 files across restarts, changing folders and returning to the root", async () => {
    const entry = enable("");
    const items = Array.from({ length: 105 }, (_, i) => ({ id: String(i), title: "File " + i, kind: "report", lifecycle: "ready" as const }));
    vi.spyOn(api, "artifacts").mockResolvedValue(items);
    const write = vi.spyOn(api, "exportArtifact").mockResolvedValue({ bytes: bytes("text"), mimeType: "text/markdown", filename: "file.md" });
    expect((await tracker.downloadAll(entry))?.saved).toBe(105);
    const [restored] = readSettings({ studioDownloads: structuredClone(downloads) }).studioDownloads;
    expect((await tracker.downloadAll(restored))?.saved).toBe(0);
    restored.folder = "Other/Nested";
    expect((await tracker.downloadAll(restored))?.saved).toBe(105);
    expect(renameDownloads([restored], "Other", "Moved")).toBe(true);
    expect(restored.folder).toBe("Moved/Nested");
    expect(restored.paths["1"]).toEqual(["Moved/Nested/File 1.md", "File 1.md"]);
    restored.folder = "";
    expect((await tracker.downloadAll(restored))?.saved).toBe(0);
    expect(write).toHaveBeenCalledTimes(210);
  });

  it("respects pending jobs and reuses local saves to the destination", async () => {
    const entry = enable();
    const job = await tracker.track(research, "art-audio", "audio", "Deep dive", "Studio");
    expect((await tracker.downloadAll(entry))?.saved).toBe(0);
    expect(await tracker.check()).toBe(0);
    expect(job.path).toBe("Studio/Deep dive.m4a");
    await tracker.save(research, { id: "art-audio", title: "Copy", kind: "audio" }, "Manual");
    expect((await tracker.downloadAll(entry))?.saved).toBe(0);
    entry.folder = "Elsewhere";
    expect((await tracker.downloadAll(entry))?.saved).toBe(1);
    expect(job.path).toBe("Manual/Copy.m4a");
    expect(job.folder).toBe("Studio");
    expect(tracker.savedPath(notebook, job.artifactId)).toBe(job.path);
  });

  it("includes ready jobs with immediate saving off and recognizes files saved before opting in", async () => {
    const job = await tracker.track(research, "art-audio", "audio", "Deep dive", null);
    await tracker.check();
    expect(job.status).toBe("ready");
    const report = { id: "existing", title: "Existing", kind: "report", lifecycle: "ready" };
    server.state.notebooks["0"][0].artifacts.push(report);
    await tracker.track(research, report.id, report.kind, report.title, "Studio");
    await tracker.check();
    const entry = enable();
    expect(await tracker.downloadAll(entry)).toEqual({ saved: 1, failed: 0 });
    expect(job).toMatchObject({ status: "ready", folder: null });
    expect(tracker.savedPath(notebook, job.artifactId)).toBe("Studio/Deep dive.m4a");
    expect(entry.paths.existing).toEqual(["Studio/Existing.md"]);
    expect([...vault.texts.keys()]).toEqual(["Studio/Existing.md"]);
  });

  it("retries individual failures and stops a download before writing on disable", async () => {
    const entry = enable();
    server.state.notebooks["0"][0].artifacts.push({ id: "r", title: "Other", kind: "report", lifecycle: "ready" });
    vi.spyOn(vault, "writeBinary").mockRejectedValueOnce(new Error("Cannot write file"));
    expect(await tracker.downloadAll(entry)).toEqual({ saved: 1, failed: 1 });
    expect(await tracker.downloadAll(entry)).toEqual({ saved: 1, failed: 0 });
    entry.folder = "Stopped";
    vi.spyOn(api, "exportArtifact").mockImplementationOnce(async () => {
      tracker.stopDownloads(entry);
      entry.enabled = false;
      return { bytes: bytes("cancelled"), mimeType: "audio/mp4", filename: "file.m4a" };
    });
    expect(await tracker.downloadAll(entry)).toBeUndefined();
    expect(vault.folders.has("Stopped")).toBe(false);
    expect(tracker.isSaving("art-audio")).toBe(false);
  });
});

describe("Studio items", () => {
  const start = async (tool: string, folder: string | null = "Studio"): Promise<StudioJob> => {
    const info = STUDIO_KINDS.find((candidate) => candidate.tool === tool)!;
    const options = requestOptions(info, Object.fromEntries(info.options.map((option) => [option.key, option.values[0]])), "en");
    const id = await api.generate(research, { tool, sourceIds: ["src-1"], language: "en", prompt: info.promptRequired ? "Summarise the sources." : undefined, options });
    return tracker.track(research, id, info.kind, info.kind + " from test", folder);
  };

  it("starts every kind with its required options", async () => {
    for (const info of STUDIO_KINDS) await start(info.tool);
    expect(server.state.notebooks["0"][0].artifacts.filter((artifact) => artifact.lifecycle === "generating").map((artifact) => artifact.kind)).toEqual(STUDIO_KINDS.map((info) => info.kind));
    expect(STUDIO_KINDS.every((info) => STUDIO_SAVE_FORMATS[info.kind])).toBe(true);
  });

  it("offers the audio formats of Gemini Notebook's own dialog, each with what it takes", async () => {
    const audio = STUDIO_KINDS.find((info) => info.kind === "audio")!;
    expect(audio.options[0].values).toEqual(["deep_dive", "brief", "immersive"]);
    const rows = (chosen: Record<string, string>): string[] => shownOptions(audio, chosen).map((option) => option.key);
    const length = audio.options[1];
    // A deep dive has a length; "Long" only in English.
    expect(rows({ format: "deep_dive" })).toEqual(["format", "length"]);
    expect(optionValues(length, { format: "deep_dive" }, "en")).toEqual(["default", "short", "long"]);
    expect(optionValues(length, { format: "deep_dive" }, "de")).toEqual(["default", "short"]);
    expect(requestOptions(audio, { format: "deep_dive", length: "long" }, "en")).toEqual({ format: "deep_dive", length: "long" });
    expect(requestOptions(audio, { format: "deep_dive", length: "long" }, "de")).toEqual({ format: "deep_dive", length: "default" });
    // Brief shows no length, and the tool still gets one.
    expect(rows({ format: "brief" })).toEqual(["format"]);
    expect(requestOptions(audio, { format: "brief", length: "short" }, "en")).toEqual({ format: "brief", length: "default" });
    // Immersive is sized in minutes, sent as a number, without a length.
    expect(rows({ format: "immersive" })).toEqual(["format", "duration_minutes"]);
    expect(requestOptions(audio, { format: "immersive", length: "short", duration_minutes: "20" }, "en")).toEqual({ format: "immersive", duration_minutes: 20 });
    expect(requestOptions(audio, { format: "immersive" }, "fr")).toEqual({ format: "immersive", duration_minutes: 5 });
    // The server takes every one of them, and refuses what the dialog never sends.
    const choices: Record<string, string>[] = [{ format: "deep_dive", length: "long" }, { format: "brief" }, { format: "immersive", duration_minutes: "40" }];
    for (const chosen of choices) {
      await api.generate(research, { tool: audio.tool, sourceIds: ["src-1"], language: "en", options: requestOptions(audio, chosen, "en") });
    }
    await expect(api.generate(research, { tool: audio.tool, sourceIds: ["src-1"], language: "de", options: { format: "deep_dive", length: "long" } })).rejects.toBeTruthy();
    await expect(api.generate(research, { tool: audio.tool, sourceIds: ["src-1"], language: "en", options: { format: "immersive", length: "default" } })).rejects.toBeTruthy();
  });

  it("offers what Gemini Notebook's dialogs offer for videos, quizzes and slide decks", async () => {
    const kind = (name: string) => STUDIO_KINDS.find((info) => info.kind === name)!;
    const start = (info: (typeof STUDIO_KINDS)[number]): Record<string, string> => Object.fromEntries(info.options.map((option) => [option.key, optionDefault(option)]));
    const rows = (info: (typeof STUDIO_KINDS)[number], chosen: Record<string, string>): string[] => shownOptions(info, chosen).map((option) => option.key);

    // A video is an Explainer with a visual style, or a Short (the tool's "vertical") without one.
    const video = kind("video");
    expect(video.options[0].values).toEqual(["explainer", "vertical"]);
    expect(rows(video, start(video))).toEqual(["format", "visual_style", "review"]);
    expect(requestOptions(video, start(video), "en")).toEqual({ format: "explainer", visual_style: "auto_select" });
    expect(rows(video, { ...start(video), format: "vertical" })).toEqual(["format", "review"]);
    expect(requestOptions(video, { ...start(video), format: "vertical", visual_style: "anime", review: "true" }, "en")).toEqual({ format: "vertical", review: true });
    // "Custom" asks for a description, which the request cannot go without.
    const custom = { ...start(video), visual_style: "custom" };
    expect(rows(video, custom)).toEqual(["format", "visual_style", "custom_visual_style", "review"]);
    expect(missingText(video, custom)?.key).toBe("custom_visual_style");
    expect(missingText(video, start(video))).toBeUndefined();
    expect(requestOptions(video, { ...custom, custom_visual_style: "  Ink sketches  " }, "en")).toEqual({ format: "explainer", visual_style: "custom", custom_visual_style: "Ink sketches" });

    // A quiz's newer options go only when they were changed, so an older extension still takes the request.
    const quiz = kind("quiz");
    expect(rows(quiz, start(quiz))).toEqual(["count", "difficulty", "include_images", "question_types"]);
    expect(requestOptions(quiz, start(quiz), "en")).toEqual({ count: "standard", difficulty: "medium" });
    const changed = { ...start(quiz), include_images: "false", question_types: "short_answer,multiple_choice" };
    expect(requestOptions(quiz, changed, "en")).toEqual({ count: "standard", difficulty: "medium", include_images: false, question_types: ["multiple_choice", "short_answer"] });

    const deck = kind("slide_deck");
    expect(requestOptions(deck, start(deck), "en")).toEqual({ format: "detailed_deck", length: "default" });
    expect(requestOptions(deck, { ...start(deck), review: "true" }, "en")).toEqual({ format: "detailed_deck", length: "default", review: true });

    // The server takes each of these requests.
    const requests: [(typeof STUDIO_KINDS)[number], Record<string, string>][] = [
      [video, start(video)],
      [video, { ...start(video), format: "vertical", review: "true" }],
      [video, { ...custom, custom_visual_style: "Ink sketches" }],
      [quiz, changed],
      [deck, { ...start(deck), review: "true" }],
    ];
    for (const [info, chosen] of requests) await api.generate(research, { tool: info.tool, sourceIds: ["src-1"], language: "en", options: requestOptions(info, chosen, "en") });
    await expect(api.generate(research, { tool: video.tool, sourceIds: ["src-1"], language: "en", options: { format: "explainer", visual_style: "custom" } })).rejects.toBeTruthy();
  });

  it.each(["brief", "explainer", "vertical"])("sends the required video options for %s", async (format) => {
    const id = await api.generate(research, { tool: "generate_video_overview", sourceIds: ["src-1"], language: "en", options: { format } });
    const request = server.state.notebooks["0"][0].artifacts.find((artifact) => artifact.id === id)!.request!;
    expect(request.format).toBe(format);
    if (format === "vertical") expect(request).not.toHaveProperty("visual_style");
    else expect(request.visual_style).toBe("auto_select");
  });

  it("saves a report once it is ready, not before", async () => {
    const job = await start("generate_report");
    expect(await tracker.check()).toBe(1);
    expect(job.status).toBe("generating");
    expect(await tracker.check()).toBe(0);
    expect(job.status).toBe("saved");
    expect(job.path).toMatch(/^Studio\/.+\.md$/);
    expect(vault.texts.get(job.path!)).toContain("Made by the fake server.");
    expect(vault.folders.has("Studio")).toBe(true);
    expect(changes).toEqual(["saved:" + job.path]);
  });

  it("keeps a disabled item in Studio across a restart and allows a later manual save", async () => {
    const job = await start("generate_audio_overview", null);
    expect(await tracker.check()).toBe(1);
    const settings = readSettings({ jobs: structuredClone(jobs), studioSaveByKind: { audio: { enabled: true, folder: "Next" } } });
    const restored = new StudioTracker(api, settings.jobs, vault, async () => undefined, async () => research, (item) => changes.push(item.status));
    expect(await restored.check()).toBe(0);
    expect(await restored.check()).toBe(0);
    expect(changes).toEqual(["ready"]);
    expect(restored.jobFor(job.artifactId)?.path).toBeUndefined();
    expect(server.state.requests.some((request) => request.name === "export_artifact")).toBe(false);
    expect(vault.folders.size + vault.texts.size + vault.binaries.size).toBe(0);

    const path = await restored.save(research, { id: job.artifactId, kind: job.kind, title: job.title }, "Manual");
    expect(path).toMatch(/^Manual\/.+\.m4a$/);
    expect(restored.jobFor(job.artifactId)).toMatchObject({ status: "saved", path });
    expect(vault.binaries.has(path)).toBe(true);
  });

  it("distinguishes the vault root from no save for two pending items of the same kind", async () => {
    server.state.artifactChecksBeforeReady = 1;
    const online = await start("generate_report", null);
    const root = await start("generate_report", "");
    expect(await tracker.check()).toBe(0);
    expect(online.status).toBe("ready");
    expect(root.path).toMatch(/^[^/]+\.md$/);
    expect([...vault.texts.keys()]).toEqual([root.path]);
    expect(server.state.requests.filter((request) => request.name === "export_artifact")).toHaveLength(1);
  });

  it("says that an item is being saved while it is, and not after", async () => {
    const seen: boolean[] = [];
    tracker.savingChanged = () => seen.push(tracker.isSaving("art-audio"));
    expect(tracker.isSaving("art-audio")).toBe(false);
    await tracker.save(research, { id: "art-audio", title: "Deep dive", kind: "audio" }, "Studio");
    expect(seen).toEqual([true, false]);
    // A save that fails ends the same way.
    seen.length = 0;
    await expect(tracker.save(research, { id: "art-audio", title: "Deep dive", kind: "nonsense" }, "Studio")).rejects.toMatchObject({ detail: { code: "export_not_supported" } });
    expect(seen).toEqual([true, false]);
  });

  it("turns a mind map into a note with a diagram and an outline", async () => {
    server.state.artifactChecksBeforeReady = 1;
    const job = await start("generate_mind_map", "");
    await tracker.check();
    const note = vault.texts.get(job.path!)!;
    expect(job.path!.endsWith(".md")).toBe(true);
    expect(note).toContain("```mermaid\nmindmap\n");
    expect(note).toContain('n2["A #quot;quoted#quot; leaf"]');
    expect(note).toContain("  - First branch\n    - A \"quoted\" leaf\n  - Second branch");
  });

  it("saves audio as the bytes it got and never overwrites a file", async () => {
    const audio = { id: "art-audio", title: "Deep dive", kind: "audio" };
    const first = await tracker.save(research, audio, "Audio");
    const second = await tracker.save(research, audio, "Audio");
    expect([first, second]).toEqual(["Audio/Deep dive.m4a", "Audio/Deep dive 2.m4a"]);
    expect([...vault.binaries.get(first)!]).toEqual([0, 1, 2, 3, 250, 251, 252]);
  });

  it("exports editable Canvas copies while keeping the Markdown job intact", async () => {
    server.state.artifactChecksBeforeReady = 1;
    const job = await start("generate_mind_map");
    await tracker.check();
    const [map] = await api.mindMaps(research);
    const path = await tracker.saveCanvas(research, map, "Studio");
    const second = await tracker.saveCanvas(research, map, "Studio");
    expect(path).toBe("Studio/" + map.title + ".canvas");
    expect(second).toBe("Studio/" + map.title + " 2.canvas");
    expect(job.path).toMatch(/\.md$/);
    const canvas = JSON.parse(vault.texts.get(path)!) as ReturnType<typeof mindMapToCanvas>;
    expect(canvas.nodes.map((card) => card.text)).toEqual([map.title, "First branch", 'A "quoted" leaf', "Second branch"]);
    expect(canvas.edges).toHaveLength(3);
    const ids = new Set(canvas.nodes.map((node) => node.id));
    expect(canvas.edges.every((edge) => ids.has(edge.fromNode) && ids.has(edge.toNode))).toBe(true);
    expect(new Set([...ids, ...canvas.edges.map((edge) => edge.id)]).size).toBe(7);
  });

  it("reserves space for tall cards and deep subtrees in the same column", () => {
    const canvas = mindMapToCanvas({ name: "Root", children: [
      { name: "Tall".repeat(500), children: [{ name: "Leaf" }] },
      { name: "Second", children: [{ name: "多".repeat(400) }, { name: "Last" }] },
    ] });
    for (const [index, card] of canvas.nodes.entries()) {
      for (const other of canvas.nodes.slice(index + 1)) {
        if (card.x === other.x) expect(card.y + card.height).toBeLessThan(other.y);
      }
    }
  });

  it("uses JSON export for a legacy note listed as a Studio map", async () => {
    // The live extension merges old maps into the artifact list. The dedicated map reader can
    // reject that id even when the same map can be exported and opened as Markdown.
    server.state.notebooks["0"][0].artifacts.push({
      id: "legacy-note", title: "Field observations", kind: "mind_map", lifecycle: "ready",
    });
    const [map] = await api.mindMaps(research);
    const path = await tracker.saveCanvas(research, map, "");
    expect(path).toBe("Field observations.canvas");
    expect(vault.texts.get(path)).toContain('"text": "Field observations"');
    const calls = server.state.requests.map((request) => request.name);
    expect(calls).toContain("export_artifact");
    expect(calls).not.toContain("get_notebook_mind_map");
  });

  it("recognizes the listed audio and video overviews and exports them with the shorter tool names", async () => {
    server.state.artifactChecksBeforeReady = 1;
    const audio = await start("generate_audio_overview");
    const video = await start("generate_video_overview");
    await tracker.check();
    expect(audio.path).toMatch(/\.m4a$/);
    expect(video.path).toMatch(/\.mp4$/);
    expect(vault.binaries.size).toBe(2);
  });

  it("marks an item that failed in Gemini Notebook", async () => {
    server.state.failGeneration = true;
    server.state.artifactChecksBeforeReady = 1;
    const job = await start("generate_quiz");
    expect(await tracker.check()).toBe(0);
    expect(job).toMatchObject({ status: "failed", error: "generation_failed" });
    expect(vault.texts.size).toBe(0);
  });

  it("lists and deletes Studio items", async () => {
    expect(await api.artifacts(research)).toEqual([{ id: "art-audio", title: "Deep dive", kind: "audio", lifecycle: "ready" }]);
    await api.deleteArtifact(research, "art-audio");
    expect(await api.artifacts(research)).toEqual([]);
  });
});

describe("mind maps", () => {
  it("rejects what is not a tree of names", () => {
    expect(readMindMap({ name: "Root", children: [{ name: "A" }] })).toEqual({ name: "Root", children: [{ name: "A" }] });
    expect(readMindMap({ title: "Root" })).toBeNull();
    expect(readMindMap({ name: "Root", children: "no" })).toBeNull();
    expect(readMindMap([{ name: "Root" }])).toBeNull();
  });

  it("writes only the outline when the map is too big to draw", () => {
    const big = { name: "Root", children: Array.from({ length: 500 }, (_unused, index) => ({ name: "Leaf " + index })) };
    const note = mindMapToMarkdown(big);
    expect(note).not.toContain("mermaid");
    expect(note.split("\n").filter((line) => line.startsWith("  - ")).length).toBe(500);
  });

  it("makes safe file names", () => {
    expect(safeFileName('Q3: "plans" / ideas #1?')).toBe("Q3 plans ideas 1");
    expect(safeFileName("   ")).toBe("Untitled");
  });
});
