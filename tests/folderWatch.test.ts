import { describe, expect, it } from "vitest";

import { fitting, inFolder, readWatchedFolder, readWatchedFolders, sameWatch, watchPlan, WATCH_BATCH, type WatchFile } from "../src/folderWatch";

const NOW = 10_000_000;
const settle = { note: 120_000, file: 20_000 };
const file = (path: string, age: number, more: Partial<WatchFile> = {}): WatchFile => ({ path, mtime: NOW - age, size: 100, note: path.endsWith(".md"), ...more });

describe("a watched folder", () => {
  it("holds its files and those of its subfolders, and is never the vault itself", () => {
    expect(inFolder("Inbox/a.md", "Inbox")).toBe(true);
    expect(inFolder("Inbox/deep/a.md", "Inbox")).toBe(true);
    expect(inFolder("Inbox2/a.md", "Inbox")).toBe(false);
    expect(inFolder("a.md", "Inbox")).toBe(false);
    expect(inFolder("a.md", "")).toBe(false);
  });

  it("sends what was never sent, the oldest first, once it is whole", () => {
    const files = [
      file("Inbox/newer.md", 200_000),
      file("Inbox/older.pdf", 900_000),
      file("Inbox/sent.md", 900_000),
      file("Elsewhere/other.md", 900_000),
      // A note that is still being written, and a file that is still being copied or is empty.
      file("Inbox/typing.md", 60_000),
      file("Inbox/copying.pdf", 5_000),
      file("Inbox/empty.md", 900_000, { size: 0 }),
      // A dropped file is whole sooner than a note.
      file("Inbox/dropped.pdf", 30_000),
    ];
    const plan = watchPlan(files, { folder: "Inbox" }, (path) => path === "Inbox/sent.md", NOW, settle);
    expect(plan.due.map((item) => item.path)).toEqual(["Inbox/older.pdf", "Inbox/newer.md", "Inbox/dropped.pdf"]);
    expect([plan.waiting, plan.failed]).toEqual([3, 0]);
  });

  it("leaves a file that failed alone until it changes", () => {
    const failing = file("Inbox/too-big.pdf", 900_000);
    const failed = { [failing.path]: failing.mtime };
    expect(watchPlan([failing], { folder: "Inbox", failed }, () => false, NOW, settle)).toEqual({ due: [], waiting: 0, failed: 1 });
    const changed = { ...failing, mtime: failing.mtime + 500_000 };
    expect(watchPlan([changed], { folder: "Inbox", failed }, () => false, NOW, settle).due).toEqual([changed]);
  });

  it("sends no more than the notebook has room for, a batch at a time", () => {
    expect(fitting(3, 47, 300)).toBe(3);
    expect(fitting(10, 295, 300)).toBe(5);
    expect(fitting(10, 300, 300)).toBe(0);
    expect(fitting(10, 320, 300)).toBe(0);
    expect(fitting(500, 0, 300)).toBe(WATCH_BATCH);
    // A plan whose limit is not known: the batch decides, and Gemini Notebook refuses what does not fit.
    expect(fitting(500, 0, undefined)).toBe(WATCH_BATCH);
    expect(fitting(2, 9_999, undefined)).toBe(2);
  });

  it("reads back only a complete record", () => {
    expect(readWatchedFolder({ folder: "Inbox", notebookId: "nb", authUserId: "0", notebookTitle: "Research", failed: { "Inbox/a.pdf": 5, bad: "x" }, full: true })).toEqual({ folder: "Inbox", notebookId: "nb", authUserId: "0", notebookTitle: "Research", failed: { "Inbox/a.pdf": 5 }, full: true });
    expect(readWatchedFolder({ folder: "", notebookId: "nb", authUserId: "0" })).toBeUndefined();
    expect(readWatchedFolder({ folder: "Inbox", authUserId: "0" })).toBeUndefined();
    expect(readWatchedFolder(null)).toBeUndefined();
  });

  it("keeps several folders, each once for a notebook", () => {
    const inbox = { folder: "Inbox", notebookId: "nb", authUserId: "0", notebookTitle: "Research" };
    const read = readWatchedFolders([inbox, { ...inbox, notebookTitle: "Renamed" }, { ...inbox, folder: "Clips" }, { ...inbox, notebookId: "other" }, { folder: "", notebookId: "nb", authUserId: "0" }, "nonsense"]);
    expect(read.map((watch) => watch.folder + " for " + watch.notebookId)).toEqual(["Inbox for nb", "Clips for nb", "Inbox for other"]);
    expect(readWatchedFolders(undefined)).toEqual([]);
    expect(readWatchedFolders({ folder: "Inbox" })).toEqual([]);
    expect(sameWatch(inbox, { folder: "Inbox", notebookId: "nb" })).toBe(true);
    expect(sameWatch(inbox, { folder: "Inbox", notebookId: "other" })).toBe(false);
  });
});
