import { describe, expect, it } from "vitest";

import { addedText, CHAT_SYNC_MS, hasLaterTurns, turnsToAdd } from "../src/chatSync";
import { chatMarkdown, chatTurnMarkdown } from "../src/chatTurns";
import type { SavedTurn } from "../src/settings";

const turn = (n: number): SavedTurn => ({ question: "Question " + n + "?", answer: "Answer " + n + ".", citations: [] });
const turns = (count: number): SavedTurn[] => Array.from({ length: count }, (_, index) => turn(index + 1));
const noLinks = (): null => null;

describe("chat auto sync", () => {
  it("runs every 15 minutes", () => {
    expect(CHAT_SYNC_MS).toBe(15 * 60 * 1000);
  });

  it("adds only the turns a chat note does not have yet", () => {
    const note = chatMarkdown("Chat with a notebook.", turns(3), noLinks);
    expect(turnsToAdd(note, turns(3), 3)).toEqual([]);
    expect(turnsToAdd(note, turns(5), 3)).toEqual([turn(4), turn(5)]);
    // What the user wrote into the note changes nothing about that.
    expect(turnsToAdd(note + "\nMy own remark.\n", turns(5), 3)).toEqual([turn(4), turn(5)]);
    // The count that was kept can be off (questions were asked in the browser before the note was saved): the note decides.
    expect(turnsToAdd(note, turns(5), 5)).toEqual([turn(4), turn(5)]);
    expect(turnsToAdd(note, turns(5), 0)).toEqual([turn(4), turn(5)]);
    // A reworded last answer is not found, so its turn is added again in full after the one before it.
    expect(turnsToAdd(note.replace("Answer 3.", "Answer 3, reworded."), turns(4), 3)).toEqual([turn(3), turn(4)]);
    // A note in which no turn is found is taken to hold as many as were written to it.
    expect(turnsToAdd("Rewritten from scratch.", turns(5), 3)).toEqual([turn(4), turn(5)]);
    expect(turnsToAdd("Rewritten from scratch.", turns(2), 3)).toEqual([]);
    // A short answer that is part of another answer is not taken for its turn: its question has to stand above it.
    const yes: SavedTurn[] = [
      { question: "First?", answer: "Yes. And more.", citations: [] },
      { question: "Second?", answer: "Yes.", citations: [] },
    ];
    expect(turnsToAdd(chatMarkdown("Chat.", yes.slice(0, 1), noLinks), yes, 1)).toEqual(yes.slice(1));
  });

  it("puts the added turns after one empty line", () => {
    const blocks = turns(2).map((item) => chatTurnMarkdown(item, noLinks));
    expect(addedText("Intro.\n", blocks)).toBe("\n" + blocks.join("\n\n") + "\n");
    expect(addedText("Intro.", blocks)).toBe("\n\n" + blocks.join("\n\n") + "\n");
    expect(addedText("Intro.\n\n", blocks)).toBe(blocks.join("\n\n") + "\n");
    expect(addedText("", blocks)).toBe(blocks.join("\n\n") + "\n");
    // A note that grows this way reads like one that was saved whole.
    const saved = chatMarkdown("Intro.", turns(1), noLinks);
    expect(saved + addedText(saved, [chatTurnMarkdown(turn(2), noLinks)])).toBe(chatMarkdown("Intro.", turns(2), noLinks));
  });

  it("follows a conversation that went on in the browser", () => {
    expect(hasLaterTurns(turns(3), turns(5))).toBe(true);
    expect(hasLaterTurns(turns(3), turns(3))).toBe(false);
    // The sidebar shows more than the newest 30 that were read: nothing is later.
    expect(hasLaterTurns(turns(33), turns(33).slice(-30))).toBe(false);
    expect(hasLaterTurns(turns(33), turns(35).slice(-30))).toBe(true);
    // Another conversation, or an empty sidebar, is not followed.
    expect(hasLaterTurns(turns(3), [{ question: "Something else?" }])).toBe(false);
    expect(hasLaterTurns([], turns(2))).toBe(false);
  });
});
