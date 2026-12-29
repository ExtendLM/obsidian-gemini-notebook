import { describe, expect, it } from "vitest";

import type { NotebookTarget } from "../src/mcp/api";
import { McpError } from "../src/mcp/errors";
import { csvToTable, decideWrite, INCLUDE_ALL, linkCitations, safeName, saveNotebook, type NotebookSaveRecord, type SaveReader, type SaveRequest, type SaveVault } from "../src/notebookSave";

const target: NotebookTarget = { extensionConnection: "conn", authUserId: "0", notebookId: "nb1" };
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;

/** A vault in memory: text files as strings, media as byte counts. */
const memoryVault = () => {
  const files = new Map<string, string | ArrayBuffer>();
  const folders = new Set<string>();
  const vault: SaveVault = {
    exists: (path) => files.has(path) || folders.has(path),
    readText: (path) => Promise.resolve(typeof files.get(path) === "string" ? (files.get(path) as string) : null),
    size: (path) => {
      const file = files.get(path);
      return file === undefined ? null : typeof file === "string" ? file.length : file.byteLength;
    },
    ensureFolder: (path) => Promise.resolve(void folders.add(path)),
    writeText: (path, text) => Promise.resolve(void files.set(path, text)),
    writeBinary: (path, data) => Promise.resolve(void files.set(path, data)),
  };
  return { files, folders, vault };
};

/** A notebook with two sources (one sent from the vault), a note, four Studio items and a chat. */
const notebookData = () => ({
  sources: [
    { id: "s1", title: "Launch plan: Q3/Q4", kind: "source" as const, ready: true, failed: false, type: "" },
    { id: "s2", title: "From my vault", kind: "source" as const, ready: true, failed: false, type: "" },
    { id: "s3", title: "Still processing", kind: "source" as const, ready: false, failed: false, type: "" },
    { id: "n1", title: "A note", kind: "note" as const, ready: true, failed: false, type: "" },
  ],
  texts: { s1: "The launch moves to **March**." } as Record<string, string>,
  notes: [{ id: "n1", title: "A note", content: "Remember the budget." }],
  artifacts: [
    { id: "a1", title: "Briefing", kind: "report", lifecycle: "ready" as const },
    { id: "a2", title: "Deep dive", kind: "audio", lifecycle: "ready" as const },
    { id: "a3", title: "Numbers", kind: "data_table", lifecycle: "ready" as const },
    { id: "a4", title: "Map", kind: "mind_map", lifecycle: "ready" as const },
    { id: "a5", title: "Not ready", kind: "report", lifecycle: "generating" as const },
  ],
  exports: { a1: "# Briefing\n\nAll on track.", a2: "AUDIOBYTES", a3: 'Name,Value\n"Budget, total",10|20\n', a4: JSON.stringify({ name: "Map", children: [{ name: "Branch" }] }) } as Record<string, string>,
  chat: { conversationId: "c1", turns: [{ question: "When?", text: "In March [1], see also [2] and [9].", citations: [{ number: 1, sourceIds: ["s1"] }, { number: 2, sourceIds: ["s2"] }] }] },
});

const setup = (data = notebookData()) => {
  const calls: string[] = [];
  const reader: SaveReader = {
    sources: () => Promise.resolve(data.sources),
    sourceText: (_target, id) => {
      calls.push("source:" + id);
      return id in data.texts ? Promise.resolve({ title: data.sources.find((source) => source.id === id)?.title ?? "", content: data.texts[id], url: "https://example.com/" + id }) : Promise.reject(new McpError("tool", "source_not_found", { code: "source_not_found" }));
    },
    notes: () => Promise.resolve(data.notes.map(({ id, title }) => ({ id, title }))),
    note: (_target, id) => Promise.resolve(data.notes.find((note) => note.id === id)!),
    artifacts: () => Promise.resolve(data.artifacts),
    exportArtifact: (_target, id) => {
      calls.push("export:" + id);
      return Promise.resolve({ filename: id, mimeType: "", bytes: bytes(data.exports[id]) });
    },
    lastChat: () => Promise.resolve(data.chat),
  };
  const memory = memoryVault();
  const record: NotebookSaveRecord = { folder: "", items: {} };
  const request = (over: Partial<SaveRequest> = {}): SaveRequest => ({
    reader,
    target,
    notebook: { id: "nb1", title: "Launch: 2027?", emoji: "🚀" },
    baseFolder: "Gemini Notebook",
    include: INCLUDE_ALL,
    record,
    takenFolders: new Set(),
    vault: memory.vault,
    vaultFileOf: (id) => (id === "s2" ? "Projects/My own note.md" : undefined),
    labels: { sources: "Sources", notes: "Notes", studio: "Studio", chat: "Chat" },
    fatal: (error) => error instanceof McpError && error.kind === "network",
    ...over,
  });
  return { data, calls, reader, record, request, ...memory };
};

const ROOT = "Gemini Notebook/Launch 2027";

describe("saving a whole notebook", () => {
  it("lays the notebook out like the extension's export, with links between the files", async () => {
    const { files, record, request } = setup();
    const progress: string[] = [];
    const report = await saveNotebook(request({ onProgress: (done, total) => progress.push(done + "/" + total) }));
    expect(report).toEqual({ folder: ROOT, index: ROOT + "/Launch 2027.md", written: 9, updated: 0, unchanged: 0, keptEdited: 0, linked: 1, failed: 0 });
    expect([...files.keys()].sort()).toEqual([
      ROOT + "/Chat/Chat.md",
      ROOT + "/Launch 2027.md",
      ROOT + "/Notes/A note.md",
      ROOT + "/Sources/Launch plan Q3 Q4.md",
      ROOT + "/Studio/Briefing.md",
      ROOT + "/Studio/Deep dive.md",
      ROOT + "/Studio/Map.md",
      ROOT + "/Studio/Numbers.md",
      ROOT + "/Studio/attachments/Deep dive.m4a",
    ].sort());
    expect(progress.at(-1)).toBe("9/9");
    const link = "[[" + ROOT + "/Launch 2027|Launch: 2027?]]";
    expect(files.get(ROOT + "/Sources/Launch plan Q3 Q4.md")).toBe(
      '---\ntype: "notebooklm-source"\nnotebooklm_id: "s1"\nnotebook: ' + JSON.stringify(link) + '\nsource_url: "https://example.com/s1"\n---\n# Launch plan: Q3/Q4\n\nThe launch moves to **March**.\n',
    );
    expect(files.get(ROOT + "/Notes/A note.md")).toContain('type: "notebooklm-note"');
    // A report brings its own heading; a media item's note embeds its file; a table and a mind map are converted.
    expect(files.get(ROOT + "/Studio/Briefing.md")).toBe('---\ntype: "notebooklm-report"\nnotebooklm_id: "a1"\nnotebook: ' + JSON.stringify(link) + "\n---\n# Briefing\n\nAll on track.\n");
    expect(files.get(ROOT + "/Studio/Deep dive.md")).toContain("# Deep dive\n\n![[" + ROOT + "/Studio/attachments/Deep dive.m4a]]");
    expect(files.get(ROOT + "/Studio/Numbers.md")).toContain("| Name | Value |\n| --- | --- |\n| Budget, total | 10\\|20 |");
    expect(files.get(ROOT + "/Studio/Map.md")).toContain("- Map\n  - Branch");
    // The chat links a citation to the saved source, or to the vault file a source came from.
    expect(files.get(ROOT + "/Chat/Chat.md")).toContain("# Chat: Launch: 2027?\n\n> [!question]\n> When?\n\nIn March ([[" + ROOT + "/Sources/Launch plan Q3 Q4|1]]), see also ([[Projects/My own note|2]]) and [9].");
    expect(files.get(ROOT + "/Launch 2027.md")).toBe(
      '---\ntype: "notebooklm-notebook"\nnotebooklm_id: "nb1"\nnotebooklm_url: "https://notebooklm.google.com/notebook/nb1"\nemoji: "🚀"\n---\n# 🚀 Launch: 2027?\n\n' +
        "## Sources\n\n- [[" + ROOT + "/Sources/Launch plan Q3 Q4|Launch plan: Q3/Q4]]\n- [[Projects/My own note|From my vault]]\n\n" +
        "## Notes\n\n- [[" + ROOT + "/Notes/A note|A note]]\n\n" +
        "## Studio\n\n- [[" + ROOT + "/Studio/Briefing|Briefing]]\n- [[" + ROOT + "/Studio/Deep dive|Deep dive]]\n- [[" + ROOT + "/Studio/Numbers|Numbers]]\n- [[" + ROOT + "/Studio/Map|Map]]\n\n" +
        "## Chat\n\n- [[" + ROOT + "/Chat/Chat|Chat]]\n",
    );
    expect(Object.keys(record.items)).toHaveLength(9);
  });

  it("saves again by the rules: unchanged, updated, edited files kept, deleted files written again", async () => {
    const { data, files, calls, request } = setup();
    await saveNotebook(request());
    calls.length = 0;
    expect(await saveNotebook(request())).toMatchObject({ written: 0, updated: 0, unchanged: 9, keptEdited: 0, failed: 0 });
    // The audio file is still there as saved, so it is not downloaded again.
    expect(calls).not.toContain("export:a2");

    data.texts.s1 = "The launch moves to April.";
    data.notes[0].content = "Remember the budget and the venue.";
    files.set(ROOT + "/Notes/A note.md", "My own words.");
    files.delete(ROOT + "/Studio/Briefing.md");
    data.sources[0].title = "Renamed in the notebook";
    const report = await saveNotebook(request());
    expect(report).toMatchObject({ written: 1, updated: 2, keptEdited: 1, failed: 0 });
    // The source follows its item at the path it was first written to; the index follows the new title.
    expect(files.get(ROOT + "/Sources/Launch plan Q3 Q4.md")).toContain("The launch moves to April.");
    expect(files.get(ROOT + "/Launch 2027.md")).toContain("- [[" + ROOT + "/Sources/Launch plan Q3 Q4|Renamed in the notebook]]");
    expect(files.get(ROOT + "/Notes/A note.md")).toBe("My own words.");
    expect(files.get(ROOT + "/Studio/Briefing.md")).toContain("All on track.");
  });

  it("never writes over a file it did not make, and gives a second notebook of the same name its own folder", async () => {
    const { files, request } = setup();
    files.set(ROOT + "/Notes/A note.md", "Someone's own note.");
    const first = await saveNotebook(request());
    expect(first.failed).toBe(0);
    expect(files.get(ROOT + "/Notes/A note.md")).toBe("Someone's own note.");
    expect(files.get(ROOT + "/Notes/A note (2).md")).toContain("Remember the budget.");

    const other = setup();
    const report = await saveNotebook(other.request({ takenFolders: new Set([ROOT.toLowerCase()]) }));
    expect(report.folder).toBe(ROOT + " (2)");
  });

  it("saves only the chosen parts", async () => {
    const { files, request } = setup();
    const report = await saveNotebook(request({ include: { sources: true, notes: false, studio: false, media: false, chat: false } }));
    expect(report).toMatchObject({ written: 2, linked: 1 });
    expect([...files.keys()].sort()).toEqual([ROOT + "/Launch 2027.md", ROOT + "/Sources/Launch plan Q3 Q4.md"]);
    expect(files.get(ROOT + "/Launch 2027.md")).not.toContain("## Studio");
  });

  it("goes on after an item that fails, and stops when nothing more can work", async () => {
    const { data, files, record, request, reader } = setup();
    data.sources.push({ id: "s4", title: "Gone", kind: "source", ready: true, failed: false, type: "" });
    const report = await saveNotebook(request());
    expect(report).toMatchObject({ written: 9, failed: 1 });
    // The index does not link to a file that was not written.
    expect(files.get(ROOT + "/Launch 2027.md")).not.toContain("Gone");

    const offline = setup();
    offline.reader.note = () => Promise.reject(new McpError("network", "offline"));
    await expect(saveNotebook(offline.request())).rejects.toMatchObject({ kind: "network" });
    // What was written before stays on record, so the next save goes on from there.
    expect(Object.keys(offline.record.items)).toEqual(["source:s1"]);

    const stopped = new AbortController();
    stopped.abort();
    await expect(saveNotebook({ ...request(), reader, record, signal: stopped.signal })).rejects.toMatchObject({ kind: "cancelled" });
  });
});

describe("the save's helpers", () => {
  it("makes names that work as files and as links", () => {
    expect(safeName('  a/b:c*d?"e<f>g|h#i^j[k]l  ', "Note")).toBe("a b c d e f g h i j k l");
    expect(safeName("...", "Note")).toBe("Note");
    expect(safeName("con", "Note")).toBe("con_");
    expect([...safeName("😀".repeat(150), "Note")]).toHaveLength(100);
  });

  it("decides what happens to a file on a later save", () => {
    const previous = { path: "a.md", hash: "h1" };
    expect(decideWrite(undefined, null, "h1")).toBe("write");
    expect(decideWrite(previous, null, "h1")).toBe("write");
    expect(decideWrite(previous, "h1", "h1")).toBe("unchanged");
    expect(decideWrite(previous, "h1", "h2")).toBe("update");
    expect(decideWrite(previous, "edited", "h2")).toBe("kept_edited");
  });

  it("links citation numbers, but not in code or formulas", () => {
    const sources = new Map([[1, "s1"], [3, "s3"]]);
    const pathOf = (id: string): string | undefined => (id === "s1" ? "Sources/One.md" : undefined);
    expect(linkCitations("Yes [1, 3] and [2].", sources, pathOf)).toBe("Yes ([[Sources/One|1]], 3) and [2].");
    expect(linkCitations("`x[1]` and $a[1]$ but [1]", sources, pathOf)).toBe("`x[1]` and $a[1]$ but ([[Sources/One|1]])");
    expect(linkCitations("A [1](https://example.com) link", sources, pathOf)).toBe("A [1](https://example.com) link");
  });

  it("turns a data table into a Markdown table", () => {
    expect(csvToTable('a,b\r\n"x ""y""","line\nbreak"\n\n')).toBe('| a | b |\n| --- | --- |\n| x "y" | line<br>break |');
    expect(csvToTable("")).toBe("");
  });
});
