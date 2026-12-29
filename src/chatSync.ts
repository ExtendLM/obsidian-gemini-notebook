// Keeping the chat in step with Gemini Notebook: which turns of a conversation a saved chat note does not have
// yet, and whether the conversation goes on after what the sidebar shows. Nothing of Obsidian in here.

import { questionCallout } from "./chatTurns";
import type { SavedTurn } from "./settings";

/** How often the chat is brought up to date by itself. */
export const CHAT_SYNC_MS = 15 * 60_000;

/** What a turn begins with in a chat note: the question as a callout, then the answer. */
const turnHead = (turn: Pick<SavedTurn, "question" | "answer">): string => questionCallout(turn.question) + "\n\n" + turn.answer.trim();

/**
 * The turns of a conversation that a chat note does not have yet. The note is searched for the latest turn it
 * holds, and what follows that one is new: so what the user wrote into the note stays, and a turn is not added
 * twice. A note in which no turn is found (it was rewritten) is taken to hold as many as were written to it.
 */
export const turnsToAdd = <Turn extends Pick<SavedTurn, "question" | "answer">>(noteText: string, turns: readonly Turn[], written: number): readonly Turn[] => {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn && noteText.includes(turnHead(turn))) return turns.slice(index + 1);
  }
  return turns.slice(Math.min(Math.max(written, 0), turns.length));
};

/** What is put at the end of a chat note: the added turns, after one empty line. */
export const addedText = (noteText: string, blocks: readonly string[]): string =>
  (noteText === "" || noteText.endsWith("\n\n") ? "" : noteText.endsWith("\n") ? "\n" : "\n\n") + blocks.join("\n\n") + "\n";

/**
 * Whether a conversation that was read again goes on after the last question the sidebar shows: questions
 * that were asked in the browser since. A conversation that no longer has that question is another matter.
 */
export const hasLaterTurns = (shown: readonly Pick<SavedTurn, "question">[], read: readonly Pick<SavedTurn, "question">[]): boolean => {
  const last = shown[shown.length - 1];
  if (!last) return false;
  for (let index = read.length - 1; index >= 0; index--) {
    if (read[index]?.question === last.question) return index < read.length - 1;
  }
  return false;
};
