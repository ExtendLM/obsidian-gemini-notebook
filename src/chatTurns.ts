// What Gemini Notebook answers, as the turns the sidebar shows and keeps, and a kept conversation as a note.

import { normalizeMath } from "./mathText";
import type { Citation } from "./mcp/api";
import type { SavedTurn } from "./settings";

/** How much of a cited text the list under an answer and a saved note show. */
export const QUOTE_MAX_CHARS = 260;
/** How much of it is kept, for the dialog a click on the citation opens. Gemini Notebook's own are up to 4,000. */
export const QUOTE_KEEP_CHARS = 4000;

/** The beginning of a cited text, for a list. */
export const shortQuote = (quote: string): string => (quote.length > QUOTE_MAX_CHARS ? quote.slice(0, QUOTE_MAX_CHARS) + "…" : quote);

type SavedCitation = SavedTurn["citations"][number];

/**
 * One question and its answer as the sidebar keeps it. `titles` names the sources by id, and `vaultId` maps
 * a source id to the one its vault file is known by, so the citation can lead back to that file.
 */
export const toSavedTurn = (
  question: string,
  answer: { text: string; citations: readonly Citation[] },
  titles: ReadonlyMap<string, string>,
  vaultId: (sourceId: string) => string,
): SavedTurn => ({
  question,
  answer: normalizeMath(answer.text),
  citations: [...answer.citations]
    .sort((a, b) => a.number - b.number)
    .map((citation) => {
      // The quote of a note with properties begins with the rule Gemini Notebook draws for them: start at the words.
      const quote = (citation.text ?? "").replace(/^\s*(?:[-_=*]{3,}\s*)+/, "").trim();
      return {
        number: citation.number,
        sourceIds: citation.sourceIds.map(vaultId),
        title: citation.sourceIds.map((id) => titles.get(id)).find((name) => !!name) ?? "",
        quote: quote.length > QUOTE_KEEP_CHARS ? quote.slice(0, QUOTE_KEEP_CHARS) + "…" : quote,
      };
    }),
});

export interface ChatSide {
  conversationId: string | undefined;
  turns: readonly SavedTurn[];
}

/**
 * The turns that "Insert entire chat" and "Save entire chat" work on. The sidebar holds a conversation's newest
 * turns only; what Gemini Notebook holds is taken when it is that same conversation and it has no fewer turns.
 */
export const wholeChatTurns = (shown: ChatSide, read: ChatSide): readonly SavedTurn[] =>
  shown.conversationId !== undefined && shown.conversationId === read.conversationId && read.turns.length >= shown.turns.length ? read.turns : shown.turns;

/** A question as a callout, the way a note shows who asked what. */
export const questionCallout = (question: string): string =>
  "> [!question]\n" +
  question
    .trim()
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");

/** One question with its answer as they are inserted into a note: the question as a callout, the answer, its sources. */
export const turnMarkdown = (turn: Pick<SavedTurn, "question" | "answer">, sources: readonly string[]): string =>
  [questionCallout(turn.question), turn.answer.trim(), ...(sources.length > 0 ? [sources.join("\n")] : [])].join("\n\n");

/**
 * A conversation as Markdown: an opening line, then every question as a callout with its answer and its
 * sources under it. `linkFor` gives the vault links of a citation whose source came from this vault.
 */
export const chatMarkdown = (intro: string, turns: readonly SavedTurn[], linkFor: (citation: SavedCitation) => string | null): string =>
  [intro, ...turns.map((turn) => chatTurnMarkdown(turn, linkFor))].join("\n\n") + "\n";

/** One turn of a saved conversation: the question as a callout, the answer, and a line for each of its sources. */
export const chatTurnMarkdown = (turn: SavedTurn, linkFor: (citation: SavedCitation) => string | null): string => {
  const parts = [questionCallout(turn.question), turn.answer.trim()];
  // One line per citation number; an answer can name the same number more than once.
  const sources = [...new Map(turn.citations.map((citation) => [citation.number, citation])).values()]
    .map((citation) => {
      const name = linkFor(citation) ?? citation.title;
      const quote = shortQuote(citation.quote.replace(/\s+/g, " ").trim());
      return name || quote ? "[" + citation.number + "] " + [name, quote].filter(Boolean).join(": ") : "";
    })
    .filter(Boolean);
  if (sources.length > 0) parts.push(sources.join("\n"));
  return parts.join("\n\n");
};

/** Whether the sidebar already shows this conversation from Gemini Notebook. */
export const sameChat = (shown: { conversationId: string | undefined; turns: readonly SavedTurn[] }, loaded: { conversationId: string | undefined; turns: readonly SavedTurn[] }): boolean =>
  shown.conversationId !== undefined &&
  shown.conversationId === loaded.conversationId &&
  shown.turns.length === loaded.turns.length &&
  shown.turns.every((turn, index) => turn.question === loaded.turns[index].question);

/**
 * Whether a conversation that was read again has more of a cited text than the kept one: turns kept by an
 * earlier version have only the beginning of each, ending in "…".
 */
export const hasFullerQuotes = (kept: readonly SavedTurn[], loaded: readonly SavedTurn[]): boolean =>
  kept.some((turn, index) =>
    turn.citations.some((citation, at) => {
      const other = loaded[index]?.citations[at];
      return other !== undefined && other.number === citation.number && citation.quote.endsWith("…") && other.quote.length > citation.quote.length;
    }),
  );
