import { describe, expect, it } from "vitest";

import { folderCounts, isUnderFolder, listed, orderIn, ordersFor, typeCounts, type Listed, type ListView } from "../src/listView";

interface Item {
  title: string;
  type: string;
  date?: number;
}
const read = (item: Item): Listed => item;
const items: Item[] = [
  { title: "Quarterly report", type: "report", date: 300 },
  { title: "audio summary", type: "audio", date: 100 },
  { title: "Zebra map", type: "mind_map" },
  { title: "Annual report 10", type: "report", date: 200 },
  { title: "Annual report 9", type: "report", date: 200 },
];
const titles = (view: Partial<ListView>): string[] => listed(items, read, { query: "", type: "", order: "original", ...view }).map((item) => item.title);

describe("a list's search, type and order", () => {
  it("offers orders by date only when most items say when they were made", () => {
    expect(ordersFor(items)).toEqual(["newest", "oldest", "title"]);
    expect(ordersFor(items.map((item) => ({ ...item, date: undefined })))).toEqual(["original", "title"]);
    // Gemini Notebook dates the notes among the sources, not the sources themselves.
    expect(ordersFor([{ title: "a", type: "pdf" }, { title: "b", type: "pdf" }, { title: "c", type: "note", date: 5 }])).toEqual(["original", "title"]);
    expect(ordersFor([])).toEqual(["original", "title"]);
  });

  it("uses the chosen order when the list offers it", () => {
    expect(orderIn("oldest", ["newest", "oldest", "title"])).toBe("oldest");
    expect(orderIn("oldest", ["original", "title"])).toBe("original");
    expect(orderIn(undefined, ["newest", "oldest", "title"])).toBe("newest");
    expect(orderIn("no such order", ["original", "title"])).toBe("original");
  });

  it("counts the types in the order they first appear", () => {
    expect([...typeCounts(items, read)]).toEqual([["report", 3], ["audio", 1], ["mind_map", 1]]);
  });

  it("keeps the order the items came in", () => {
    expect(titles({})).toEqual(items.map((item) => item.title));
  });

  it("sorts by date, with what has no date last, and by title", () => {
    expect(titles({ order: "newest" })).toEqual(["Quarterly report", "Annual report 10", "Annual report 9", "audio summary", "Zebra map"]);
    expect(titles({ order: "oldest" })).toEqual(["audio summary", "Annual report 10", "Annual report 9", "Quarterly report", "Zebra map"]);
    // By title: capitals do not matter, and 9 comes before 10.
    expect(titles({ order: "title" })).toEqual(["Annual report 9", "Annual report 10", "audio summary", "Quarterly report", "Zebra map"]);
  });

  it("offers the folders of a list of files, each with what lies in it and below it", () => {
    const counts = folderCounts(["", "Inbox", "Inbox", "Inbox/Clips", "Projects/2026/Q1", ""]);
    expect([...counts]).toEqual([["", 2], ["Inbox", 3], ["Inbox/Clips", 1], ["Projects", 1], ["Projects/2026", 1], ["Projects/2026/Q1", 1]]);
    expect(isUnderFolder("Inbox/Clips", "Inbox")).toBe(true);
    expect(isUnderFolder("Inbox", "Inbox")).toBe(true);
    expect(isUnderFolder("Inbox2", "Inbox")).toBe(false);
    // The top folder shows only what lies directly in it.
    expect(isUnderFolder("", "")).toBe(true);
    expect(isUnderFolder("Inbox", "")).toBe(false);
  });

  it("narrows to a type and to the searched words, together", () => {
    expect(titles({ type: "report" })).toEqual(["Quarterly report", "Annual report 10", "Annual report 9"]);
    expect(titles({ query: "  REPORT " })).toEqual(["Quarterly report", "Annual report 10", "Annual report 9"]);
    expect(titles({ query: "annual", type: "report", order: "title" })).toEqual(["Annual report 9", "Annual report 10"]);
    expect(titles({ query: "report", type: "audio" })).toEqual([]);
    expect(titles({ query: "nothing like it" })).toEqual([]);
  });
});
