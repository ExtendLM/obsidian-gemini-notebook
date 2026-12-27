import { describe, expect, it } from "vitest";

import { fileTitle, isExportedByExtendLM, noteToSourceText } from "../src/noteText";

describe("noteToSourceText", () => {
  it("turns links and embeds into their text", () => {
    const text = noteToSourceText("a/Note.md", "See [[Other note]] and [[folder/Deep.md|the deep one]].\n![[photo.png|300]] ![[Other#Heading]] [[#Local]] [[Other#^block]]");
    expect(text).toBe("See Other note and the deep one.\nphoto.png Other (Heading) Local Other");
  });

  it("leaves code alone and drops comments", () => {
    const text = noteToSourceText("n.md", "a %% hidden %% b\n`[[inline]]`\n```\n[[fenced]]\n```\n[[after]]");
    expect(text).toBe("a  b\n`[[inline]]`\n```\n[[fenced]]\n```\nafter");
  });

  it("is never empty", () => {
    expect(noteToSourceText("folder/Empty note.md", "  \n%% only a comment %%\n")).toBe("Empty note");
  });
});

describe("helpers", () => {
  it("names files", () => {
    expect(fileTitle("a/b/Note.md")).toBe("Note");
    expect(fileTitle("a/b/paper.pdf")).toBe("paper.pdf");
  });

  it("recognises notes exported by ExtendLM", () => {
    expect(isExportedByExtendLM({ notebooklm_id: "abc" })).toBe(true);
    expect(isExportedByExtendLM({ type: "notebooklm-note" })).toBe(true);
    expect(isExportedByExtendLM({ type: "meeting" })).toBe(false);
    expect(isExportedByExtendLM(undefined)).toBe(false);
  });
});
