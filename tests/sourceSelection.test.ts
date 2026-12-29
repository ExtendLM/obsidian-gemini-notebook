// Which sources questions and Studio items use: what the "Sources" link says, and what the dialog's choice changes.

import { describe, expect, it } from "vitest";

import { usableSourceIds, type NotebookSource } from "../src/mcp/api";
import { isSelectable, offAfterChoice, sameIds, sourceSelection } from "../src/sourceSelection";

const source = (id: string, more: Partial<Pick<NotebookSource, "title" | "kind" | "ready" | "failed">> = {}): NotebookSource => ({ id, title: "Source " + id, kind: "source", ready: true, failed: false, type: "", ...more });
const sources = [source("a"), source("b"), source("c"), source("busy", { ready: false }), source("bad", { ready: false, failed: true }), source("note", { kind: "note" })];

describe("the choice of sources", () => {
  it("is all of them until one is switched off, and counts only what can be used", () => {
    expect(sourceSelection(sources, [])).toBe("all");
    expect(sourceSelection(sources, ["b"])).toEqual({ on: 2, of: 3 });
    expect(sourceSelection(sources, ["a", "b", "c"])).toEqual({ on: 0, of: 3 });
    // A switch of a source that cannot be used anyway, or that is gone, limits nothing.
    expect(sourceSelection(sources, ["busy", "note", "gone"])).toBe("all");
    expect(sourceSelection([], [])).toBe("all");
  });

  it("says only that it is limited while the list was not read", () => {
    expect(sourceSelection(null, [])).toBe("all");
    expect(sourceSelection(null, ["b"])).toBe("limited");
  });

  it("offers ready sources only, never a note", () => {
    expect(sources.filter(isSelectable).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("switches off what was not ticked and leaves what could not be ticked as it was", () => {
    expect(offAfterChoice(sources, [], new Set(["a", "b", "c"]))).toEqual([]);
    expect(offAfterChoice(sources, [], new Set(["a"]))).toEqual(["b", "c"]);
    expect(offAfterChoice(sources, ["a", "b"], new Set(["a", "b", "c"]))).toEqual([]);
    // "busy" was off before it could be chosen: it stays off. "gone" is no longer in the notebook: dropped.
    expect(offAfterChoice(sources, ["busy", "gone"], new Set(["a", "c"]))).toEqual(["b", "busy"]);
    // A note is never switched, whatever was kept for its id.
    expect(offAfterChoice(sources, ["note"], new Set(["a", "b", "c"]))).toEqual([]);
    // What a question may use afterwards is exactly what was ticked.
    const off = offAfterChoice(sources, ["busy"], new Set(["a", "c"]));
    expect(usableSourceIds(sources, (id) => !off.includes(id))).toEqual(["a", "c"]);
  });

  it("knows an unchanged choice, in any order", () => {
    expect(sameIds([], [])).toBe(true);
    expect(sameIds(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameIds(["a"], ["a", "b"])).toBe(false);
    expect(sameIds(["a", "c"], ["a", "b"])).toBe(false);
  });
});
