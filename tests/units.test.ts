import { describe, expect, it } from "vitest";

import { setLocale, t, tCount } from "../src/i18n";
import de from "../src/locales/de";
import en from "../src/locales/en";
import es from "../src/locales/es";
import fr from "../src/locales/fr";
import zh from "../src/locales/zh";
import { chatMarkdown, hasFullerQuotes, questionCallout, sameChat, shortQuote, toSavedTurn, turnMarkdown, wholeChatTurns } from "../src/chatTurns";
import { itemDocument } from "../src/notebookSave";
import { folderSetting, rememberedAfter, rememberedFolder } from "../src/savedFolder";
import { usableSourceIds, type NotebookSource } from "../src/mcp/api";
import { isAllowedServerUrl } from "../src/mcp/http";
import { codeChallenge, randomToken } from "../src/mcp/pkce";
import { sseDataPayloads } from "../src/mcp/sse";

describe("sources a question may name", () => {
  const list: NotebookSource[] = [
    { id: "s1", title: "Ready", kind: "source", ready: true, failed: false, type: "" },
    { id: "s2", title: "Switched off", kind: "source", ready: true, failed: false, type: "" },
    { id: "s3", title: "Being processed", kind: "source", ready: false, failed: false, type: "" },
    { id: "s4", title: "Failed", kind: "source", ready: false, failed: true, type: "" },
    { id: "n1", title: "A note", kind: "note", ready: true, failed: false, type: "" },
  ];

  it("names ready sources that are switched on, and never a note", () => {
    expect(usableSourceIds(list, (id) => id !== "s2")).toEqual(["s1"]);
    expect(usableSourceIds(list, () => true)).toEqual(["s1", "s2"]);
    expect(usableSourceIds([list[4]], () => true)).toEqual([]);
  });
});

describe("chat turns", () => {
  const titles = new Map([["s1", "Meeting notes"], ["s2", "Launch plan"]]);

  it("keeps an answer with its citations in order, named and with a short quote", () => {
    const turn = toSavedTurn(
      "When?",
      { text: "In March [1] [2].", citations: [{ number: 2, sourceIds: ["s2"], text: "Budget review." }, { number: 1, sourceIds: ["part-of-s1"], text: "--------\n\ntags: [x]\nLaunch moves to March." }] },
      titles,
      (id) => (id === "part-of-s1" ? "s1" : id),
    );
    expect(turn.question).toBe("When?");
    expect(turn.citations.map((citation) => citation.number)).toEqual([1, 2]);
    // The first citation's source is known to the vault under another id and has no title of its own.
    expect(turn.citations[0]).toEqual({ number: 1, sourceIds: ["s1"], title: "", quote: "tags: [x]\nLaunch moves to March." });
    expect(turn.citations[1].title).toBe("Launch plan");
    // The whole cited text is kept, for the dialog a click opens; Gemini Notebook's own are up to 4,000 characters.
    const kept = (length: number): number => toSavedTurn("Q", { text: "A", citations: [{ number: 1, sourceIds: ["s1"], text: "x".repeat(length) }] }, titles, (id) => id).citations[0].quote.length;
    expect([kept(400), kept(4000), kept(5000)]).toEqual([400, 4000, 4001]);
    // An answer goes into a note with its question above it as a callout, and its sources under it.
    const nl = String.fromCharCode(10);
    expect(questionCallout(" When is the launch?" + nl + "And why? ")).toBe("> [!question]" + nl + "> When is the launch?" + nl + "> And why?");
    expect(turnMarkdown({ question: "When is the launch?", answer: " In **March** [1]. " }, ["[1] [[Meeting notes]]", "[2] Web page"])).toBe(
      ["> [!question]", "> When is the launch?", "", "In **March** [1].", "", "[1] [[Meeting notes]]", "[2] Web page"].join(nl),
    );
    expect(turnMarkdown({ question: "Why?", answer: "Because." }, [])).toBe(["> [!question]", "> Why?", "", "Because."].join(nl));
    // A conversation kept with cut texts takes the whole ones when it is read again; nothing else counts as fuller.
    const keptTurn = (quote: string) => ({ question: "Q", answer: "A", citations: [{ number: 1, title: "", quote, sourceIds: ["s1"] }] });
    expect(hasFullerQuotes([keptTurn("x".repeat(260) + "…")], [keptTurn("x".repeat(800))])).toBe(true);
    expect(hasFullerQuotes([keptTurn("x".repeat(800))], [keptTurn("x".repeat(800))])).toBe(false);
    expect(hasFullerQuotes([keptTurn("short and whole")], [keptTurn("short and whole, with more")])).toBe(false);
    expect(hasFullerQuotes([keptTurn("x".repeat(260) + "…")], [])).toBe(false);
    // The entire chat: what Gemini Notebook holds, when that is the conversation on screen and it has no fewer turns.
    const side = (conversationId: string | undefined, count: number) => ({ conversationId, turns: Array.from({ length: count }, (_, index) => keptTurn("quote " + index)) });
    const onScreen = side("conv", 30);
    const whole = side("conv", 35);
    expect(wholeChatTurns(onScreen, whole)).toBe(whole.turns);
    expect(wholeChatTurns(onScreen, side("another", 35))).toBe(onScreen.turns);
    expect(wholeChatTurns(onScreen, side("conv", 12))).toBe(onScreen.turns);
    const unnamed = side(undefined, 30);
    expect(wholeChatTurns(unnamed, side(undefined, 35))).toBe(unnamed.turns);
    // A list shows its beginning.
    expect([shortQuote("x".repeat(260)).length, shortQuote("x".repeat(400)).length, shortQuote("x".repeat(400)).endsWith("…")]).toEqual([260, 261, true]);
  });

  it("writes a conversation as a note with a callout per question", () => {
    const turns = [
      { question: "When is the launch?\nAnd why?", answer: "In **March** [1].", citations: [{ number: 1, title: "Meeting notes", quote: "Launch moves\nto March.", sourceIds: ["s1"] }, { number: 1, title: "Meeting notes", quote: "Launch moves\nto March.", sourceIds: ["s1"] }] },
      { question: "Who decides?", answer: "The sources do not say.", citations: [] },
    ];
    const text = chatMarkdown("Chat with “Launch”, saved on 2026-12-28.", turns, (citation) => (citation.sourceIds?.includes("s1") ? "[[Meeting notes]]" : null));
    expect(text).toBe(
      "Chat with “Launch”, saved on 2026-12-28.\n\n> [!question]\n> When is the launch?\n> And why?\n\nIn **March** [1].\n\n[1] [[Meeting notes]]: Launch moves to March.\n\n> [!question]\n> Who decides?\n\nThe sources do not say.\n",
    );
    // Without a vault file the source's title stands in.
    expect(chatMarkdown("Intro", [turns[0]], () => null)).toContain("[1] Meeting notes: Launch moves to March.");
  });

  it("remembers a folder for saved files, with the vault's top folder apart from 'not set'", () => {
    expect(rememberedFolder("")).toBeNull();
    expect(rememberedFolder("  ")).toBeNull();
    expect(rememberedFolder("/")).toBe("");
    expect(rememberedFolder("Notes/Chats/")).toBe("Notes/Chats");
    // Chosen in the dialog, where an empty folder is the top folder.
    expect(folderSetting("", false)).toBe("/");
    expect(folderSetting("Notes/Chats", false)).toBe("Notes/Chats");
    // Typed in the settings, where an empty field asks every time.
    expect(folderSetting("", true)).toBe("");
    expect(folderSetting(" / ", true)).toBe("/");
    expect(folderSetting("/Notes/", true)).toBe("Notes");
    expect(rememberedFolder(folderSetting("", false))).toBe("");
    // After a dialog whose switch showed what was remembered: on keeps the folder as it is now, off forgets it.
    expect(rememberedAfter("Notes/Chats/", true)).toBe("Notes/Chats");
    expect(rememberedAfter("", true)).toBe("/");
    expect(rememberedAfter("Notes/Chats", false)).toBe("");
    expect(rememberedFolder(rememberedAfter("Notes", false))).toBeNull();
  });

  it("writes a source or a note as a vault note with its properties", () => {
    expect(itemDocument({ id: "s1", kind: "source", title: "Web page", content: "Text.", url: "https://example.com" })).toBe('---\ntype: "notebooklm-source"\nnotebooklm_id: "s1"\nsource_url: "https://example.com"\n---\n# Web page\n\nText.\n');
    // A text that brings its own heading gets no second one; a note has no address.
    expect(itemDocument({ id: "n1", kind: "note", title: "Ideas", content: "# Ideas\n\nOne." }, "[[Index|Notebook]]")).toBe('---\ntype: "notebooklm-note"\nnotebooklm_id: "n1"\nnotebook: "[[Index|Notebook]]"\n---\n# Ideas\n\nOne.\n');
  });

  it("knows the conversation that is already on screen", () => {
    const turn = { question: "Q", answer: "A", citations: [] };
    expect(sameChat({ conversationId: "c1", turns: [turn] }, { conversationId: "c1", turns: [{ ...turn, answer: "A again" }] })).toBe(true);
    expect(sameChat({ conversationId: "c1", turns: [turn] }, { conversationId: "c1", turns: [turn, turn] })).toBe(false);
    expect(sameChat({ conversationId: "c1", turns: [turn] }, { conversationId: "c2", turns: [turn] })).toBe(false);
    expect(sameChat({ conversationId: undefined, turns: [] }, { conversationId: undefined, turns: [] })).toBe(false);
  });
});

describe("event streams", () => {
  it("reads data payloads and skips comments", () => {
    expect(sseDataPayloads(": keepalive\n\nevent: message\ndata: {\"a\":1}\n\nevent: message\r\ndata: one\r\ndata: two\r\n\r\n")).toEqual(['{"a":1}', "one\ntwo"]);
    expect(sseDataPayloads("data: last")).toEqual(["last"]);
    expect(sseDataPayloads("")).toEqual([]);
  });
});

describe("PKCE", () => {
  it("matches the RFC 7636 example", async () => {
    expect(await codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("makes URL-safe tokens of the needed length", () => {
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(18)).toMatch(/^[A-Za-z0-9_-]{24}$/);
  });
});

describe("server addresses", () => {
  it("accepts HTTPS and local HTTP only", () => {
    expect(isAllowedServerUrl("https://mcp.extendlm.com/mcp")).toBe(true);
    expect(isAllowedServerUrl("http://127.0.0.1:28600/mcp")).toBe(true);
    expect(isAllowedServerUrl("http://example.com/mcp")).toBe(false);
    expect(isAllowedServerUrl("https://user:pass@example.com/mcp")).toBe(false);
    expect(isAllowedServerUrl("not a url")).toBe(false);
  });
});

describe("texts", () => {
  const translations = { de, es, fr, zh };

  it("has every text in every language, with the same placeholders", () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const [language, texts] of Object.entries(translations)) {
      expect(Object.keys(texts).sort(), language).toEqual(Object.keys(en).sort());
      for (const key of Object.keys(en) as (keyof typeof en)[]) {
        expect(texts[key], language + " " + key).toBeTruthy();
        expect(placeholders(texts[key]), language + " " + key).toEqual(placeholders(en[key]));
      }
    }
  });

  it("follows Obsidian's language and falls back to English", () => {
    setLocale("de");
    expect(t("common_cancel")).toBe("Abbrechen");
    expect(tCount("pick_notebook_sources", 1)).toBe("1 Quelle");
    setLocale("es-419");
    expect(t("common_cancel")).toBe("Cancelar");
    setLocale("fr");
    expect(t("command_sign_in")).toBe("Se connecter");
    setLocale("zh-TW");
    expect(t("common_cancel")).toBe("取消");
    setLocale("xx");
    expect(t("common_cancel")).toBe("Cancel");
    expect(t("send_progress", { index: 2, total: 5, title: "A" })).toBe("Sending 2 of 5: A");
    setLocale("en");
  });
});
