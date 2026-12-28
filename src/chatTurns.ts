// What Gemini Notebook answers, as the turns the sidebar shows and keeps, and a kept conversation as a note.

import { normalizeMath } from "./mathText";
import type { Citation } from "./mcp/api";
import type { SavedTurn } from "./settings";

export const QUOTE_MAX_CHARS = 260;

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
        quote: quote.length > QUOTE_MAX_CHARS ? quote.slice(0, QUOTE_MAX_CHARS) + "…" : quote,
      };
    }),
});

/**
 * A conversation as Markdown: an opening line, then every question as a callout with its answer and its
 * sources under it. `linkFor` gives the vault links of a citation whose source came from this vault.
 */
export const chatMarkdown = (intro: string, turns: readonly SavedTurn[], linkFor: (citation: SavedCitation) => string | null): string => {
  const parts = [intro];
  for (const turn of turns) {
    const question = turn.question
      .trim()
      .split("\n")
      .map((line) => "> " + line)
      .join("\n");
    parts.push("> [!question]\n" + question, turn.answer.trim());
    // One line per citation number; an answer can name the same number more than once.
    const sources = [...new Map(turn.citations.map((citation) => [citation.number, citation])).values()]
      .map((citation) => {
        const name = linkFor(citation) ?? citation.title;
        const quote = citation.quote.replace(/\s+/g, " ").trim();
        return name || quote ? "[" + citation.number + "] " + [name, quote].filter(Boolean).join(": ") : "";
      })
      .filter(Boolean);
    if (sources.length > 0) parts.push(sources.join("\n"));
  }
  return parts.join("\n\n") + "\n";
};

/** How the setting for saved chats writes the vault's top folder; empty there means "ask every time". */
const TOP_FOLDER = "/";

const trimFolder = (value: string): string => value.trim().replace(/^\/+|\/+$/g, "");

/** The folder chats are saved to without asking, from its setting: null asks, "" is the vault's top folder. */
export const rememberedFolder = (setting: string): string | null => (setting.trim() ? trimFolder(setting) : null);

/** What the setting holds for a folder as it was typed or chosen; `ask` is what an empty one means. */
export const folderSetting = (folder: string, ask: boolean): string => {
  if (!folder.trim()) return ask ? "" : TOP_FOLDER;
  return trimFolder(folder) || TOP_FOLDER;
};

/** Whether the sidebar already shows this conversation from Gemini Notebook. */
export const sameChat = (shown: { conversationId: string | undefined; turns: readonly SavedTurn[] }, loaded: { conversationId: string | undefined; turns: readonly SavedTurn[] }): boolean =>
  shown.conversationId !== undefined &&
  shown.conversationId === loaded.conversationId &&
  shown.turns.length === loaded.turns.length &&
  shown.turns.every((turn, index) => turn.question === loaded.turns[index].question);
