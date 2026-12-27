// The sources an answer cites, as lines to put under it. The answer's text already carries its own [1] marks.

import type { Answer } from "./mcp/api";

/** "[1] Source title" lines for the citations an answer uses, in citation order. */
export const citationLines = (answer: Pick<Answer, "citations">, titles: ReadonlyMap<string, string>): string[] => {
  const lines: string[] = [];
  const seen = new Set<number>();
  for (const citation of [...answer.citations].sort((a, b) => a.number - b.number)) {
    if (seen.has(citation.number)) continue;
    seen.add(citation.number);
    const names = citation.sourceIds.map((id) => titles.get(id)).filter((title): title is string => !!title);
    if (names.length) lines.push("[" + citation.number + "] " + [...new Set(names)].join(", "));
  }
  return lines;
};
