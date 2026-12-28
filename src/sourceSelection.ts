// Which of a notebook's sources questions and Studio items use. The plugin keeps the sources that are switched
// off, per notebook; these functions say what that amounts to and what a choice in the dialog changes.

import type { NotebookSource } from "./mcp/api";

/** "all": none is off. "limited": some are off, and the list was not read, so not how many of how many. */
export type SourceSelection = "all" | "limited" | { on: number; of: number };

/** Only a source that Gemini Notebook finished processing can be used; notes in the list never are. */
export const isSelectable = (source: NotebookSource): boolean => source.kind === "source" && source.ready;

export const sourceSelection = (sources: readonly NotebookSource[] | null, off: readonly string[]): SourceSelection => {
  if (!sources) return off.length > 0 ? "limited" : "all";
  const usable = sources.filter(isSelectable);
  const on = usable.filter((source) => !off.includes(source.id)).length;
  return on === usable.length ? "all" : { on, of: usable.length };
};

/**
 * The sources that are off after the dialog: the selectable ones that were not ticked. A source that could
 * not be ticked (still being processed, failed) keeps what it had, and a source that is gone is dropped.
 */
export const offAfterChoice = (sources: readonly NotebookSource[], off: readonly string[], chosen: ReadonlySet<string>): string[] =>
  sources.filter((source) => source.kind === "source" && (isSelectable(source) ? !chosen.has(source.id) : off.includes(source.id))).map((source) => source.id);

export const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));
