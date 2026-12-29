// The Generate dialog's options as data: the copy that ships, the file read from ExtendLM's website, and what
// is kept of it between starts.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MCP_SERVER_URL, STUDIO_CONFIG_URL } from "../src/config";
import builtIn from "../src/studio.json";
import { configLabel, parseStudioConfig, readableId, STUDIO_KIND_NAMES } from "../src/studioConfig";
import {
  afterStudioConfigRead,
  isStudioConfigDue,
  readStudioConfig,
  savedStudioConfig,
  STUDIO_CONFIG_FRESH_MS,
  STUDIO_CONFIG_MAX_CHARS,
  STUDIO_CONFIG_RETRY_MS,
  studioConfigUrl,
} from "../src/studioConfigLoader";
import { BUILT_IN_STUDIO_CONFIG, languagesFor, matchLanguage, optionValues, requestOptions, shownOptions, STUDIO_KINDS, studioKindsFrom } from "../src/studioKinds";
import { startFakeServer, type FakeServer } from "./fakeServer.mjs";
import { fetchHttp } from "./helpers";

const kindsOf = (options: unknown[]) => ({ schemaVersion: 1, kinds: { audio: { options } } });
const audioOf = (options: unknown[]) => parseStudioConfig(kindsOf(options))?.kinds.audio;

describe("the built-in Studio config", () => {
  it("is well formed for every kind the plugin generates", () => {
    expect(Object.keys(BUILT_IN_STUDIO_CONFIG.kinds).sort()).toEqual([...STUDIO_KIND_NAMES].sort());
    expect(Object.keys(builtIn.kinds).sort()).toEqual([...STUDIO_KIND_NAMES].sort());
    // Nothing was dropped or changed while it was checked.
    for (const kind of STUDIO_KIND_NAMES) expect(BUILT_IN_STUDIO_CONFIG.kinds[kind]).toEqual(builtIn.kinds[kind].options);
    expect(STUDIO_KINDS.map((info) => info.kind)).toEqual([...STUDIO_KIND_NAMES]);
  });

  it("matches the file in ExtendLM's website project when that project is next to this one", () => {
    const website = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "website", "public", "ext", "obsidian-studio.json");
    if (!existsSync(website)) return;
    const published: unknown = JSON.parse(readFileSync(website, "utf8"));
    const config = parseStudioConfig(published);
    // Every kind the file names has to pass, or installed plugins silently keep their built-in options for it.
    expect(config).not.toBeNull();
    expect(Object.keys(config!.kinds).sort()).toEqual(Object.keys((published as { kinds: object }).kinds).sort());
    // And the copy that ships is the same, so a new install starts with what the website says.
    expect(config).toEqual(BUILT_IN_STUDIO_CONFIG);
    expect(published).toEqual(builtIn);
  });
});

describe("a Studio config that was read", () => {
  it("is refused as a whole when it is not a config for this plugin", () => {
    expect(parseStudioConfig(undefined)).toBeNull();
    expect(parseStudioConfig("<!doctype html><html></html>")).toBeNull();
    expect(parseStudioConfig([])).toBeNull();
    expect(parseStudioConfig({ kinds: {} })).toBeNull();
    expect(parseStudioConfig({ schemaVersion: 2, kinds: {} })).toBeNull();
    expect(parseStudioConfig({ schemaVersion: 1, kinds: [] })).toBeNull();
    expect(parseStudioConfig({ schemaVersion: 1, kinds: {} })).toEqual({ kinds: {}, labels: {} });
  });

  it("offers Gemini Notebook's languages, and for a Short video the ones a Short takes", () => {
    const all = languagesFor(null);
    expect(all).toHaveLength(80);
    expect(all).toEqual(builtIn.languages);
    expect([all[0], all[9], all[79]]).toEqual([{ code: "af", name: "Afrikaans" }, { code: "en", name: "English" }, { code: "ja", name: "日本語" }]);
    expect(new Set(all.map((language) => language.code)).size).toBe(80);
    // Every kind takes the whole list, a video too while it is an Explainer.
    for (const info of STUDIO_KINDS) expect(languagesFor(null, info.kind, {})).toEqual(all);
    expect(languagesFor(null, "video", { format: "explainer" })).toEqual(all);
    const short = languagesFor(null, "video", { format: "vertical" });
    expect(short).toHaveLength(80 - 11 + 3);
    for (const code of ["ceb", "ht", "gom", "la", "mai", "my", "nn", "or", "ps", "sd", "th"]) expect(short.some((language) => language.code === code), code).toBe(false);
    expect(short.slice(-3)).toEqual([
      { code: "en-AU", name: "English (Australia)" },
      { code: "en-IN", name: "English (India)" },
      { code: "en-GB", name: "English (United Kingdom)" },
    ]);
    expect(short.filter((language) => !all.some((other) => other.code === language.code))).toHaveLength(3);
  });

  it("finds the language of the list that a code from Obsidian or from a setting means", () => {
    const all = languagesFor(null);
    expect(matchLanguage(all, "de")).toBe("de");
    expect(matchLanguage(all, "PT-br")).toBe("pt-BR");
    // Obsidian writes these another way than Gemini Notebook.
    expect([matchLanguage(all, "zh"), matchLanguage(all, "zh-TW"), matchLanguage(all, "pt"), matchLanguage(all, "no")]).toEqual(["zh-CN", "zh-TW", "pt-PT", "nb"]);
    // A regional form the list lacks is its language.
    expect([matchLanguage(all, "en-GB"), matchLanguage(all, "de-AT")]).toEqual(["en", "de"]);
    expect(matchLanguage(languagesFor(null, "video", { format: "vertical" }), "en-GB")).toBe("en-GB");
    expect([matchLanguage(all, "tlh"), matchLanguage(all, ""), matchLanguage([], "en"), matchLanguage(all, "constructor")]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("takes a published list of languages and its rules, and keeps the built-in ones when they are not well formed", () => {
    const base = { schemaVersion: 1, kinds: {} };
    const config = parseStudioConfig({
      ...base,
      languages: [{ code: "en", name: "English" }, { code: "tlh", name: "  tlhIngan Hol  " }, { code: "de", name: "Deutsch" }],
      languageRules: [{ kind: "audio", when: { format: ["immersive"] }, remove: ["tlh"], add: [{ code: "en-GB", name: "English (United Kingdom)" }] }],
    })!;
    expect(config.languages).toEqual([{ code: "en", name: "English" }, { code: "tlh", name: "tlhIngan Hol" }, { code: "de", name: "Deutsch" }]);
    expect(languagesFor(config).map((language) => language.code)).toEqual(["en", "tlh", "de"]);
    expect(languagesFor(config, "audio", { format: "immersive" }).map((language) => language.code)).toEqual(["en", "de", "en-GB"]);
    expect(languagesFor(config, "audio", { format: "brief" }).map((language) => language.code)).toEqual(["en", "tlh", "de"]);
    // Its rules replace the built-in ones: a Short video has no rule here.
    expect(languagesFor(config, "video", { format: "vertical" }).map((language) => language.code)).toEqual(["en", "tlh", "de"]);
    // No rules at all is a valid choice; no list is not.
    expect(parseStudioConfig({ ...base, languageRules: [] })!.languageRules).toEqual([]);
    expect(languagesFor(parseStudioConfig({ ...base, languageRules: [] }), "video", { format: "vertical" })).toHaveLength(80);

    const refusedLists: unknown[] = [
      [],
      "en",
      [{ code: "en" }],
      [{ code: "en", name: "" }],
      [{ code: "en", name: "   " }],
      [{ code: "english language", name: "English" }],
      [{ code: "<en>", name: "English" }],
      [{ code: "en", name: "English" }, { code: "en", name: "English again" }],
      [{ code: "en", name: "x".repeat(61) }],
      [{ code: "en", name: "Eng" + String.fromCharCode(10) + "lish" }],
      Array.from({ length: 301 }, (_, index) => ({ code: "x" + String(index).padStart(3, "0").replace(/d/g, (digit) => "abcdefghij"[Number(digit)]), name: "Language" })),
    ];
    for (const languages of refusedLists) {
      const read = parseStudioConfig({ ...base, languages })!;
      expect(read.languages, JSON.stringify(languages).slice(0, 80)).toBeUndefined();
      expect(languagesFor(read)).toHaveLength(80);
    }
    const refusedRules: unknown[] = [
      "none",
      [{ kind: "comic", remove: ["en"] }],
      [{ kind: "video", when: {}, remove: ["en"] }],
      [{ kind: "video", when: { language: ["en"] }, remove: ["en"] }],
      [{ kind: "video", remove: "en" }],
      [{ kind: "video", remove: ["not a code"] }],
      [{ kind: "video", add: [{ code: "en-GB" }] }],
      Array.from({ length: 21 }, () => ({ kind: "video", remove: ["en"] })),
    ];
    for (const languageRules of refusedRules) {
      const read = parseStudioConfig({ ...base, languageRules })!;
      expect(read.languageRules, JSON.stringify(languageRules).slice(0, 80)).toBeUndefined();
      expect(languagesFor(read, "video", { format: "vertical" })).toHaveLength(72);
    }
  });

  it("changes the options of the kinds it names and leaves the others as built in", () => {
    const config = parseStudioConfig({
      schemaVersion: 1,
      kinds: {
        audio: { options: [{ key: "format", values: ["deep_dive", "roundtable"] }, { key: "pace", values: ["calm", "quick"], sentWhen: { format: ["roundtable"] } }] },
        comic: { options: [{ key: "style", values: ["default"] }] },
      },
    })!;
    expect(Object.keys(config.kinds)).toEqual(["audio"]);
    const kinds = studioKindsFrom(config);
    expect(kinds.map((info) => info.kind)).toEqual(STUDIO_KINDS.map((info) => info.kind));
    const audio = kinds.find((info) => info.kind === "audio")!;
    expect(audio.tool).toBe("generate_audio_overview");
    expect(shownOptions(audio, { format: "deep_dive" }).map((option) => option.key)).toEqual(["format"]);
    expect(shownOptions(audio, { format: "roundtable" }).map((option) => option.key)).toEqual(["format", "pace"]);
    expect(requestOptions(audio, { format: "roundtable", pace: "quick" }, "en")).toEqual({ format: "roundtable", pace: "quick" });
    expect(kinds.find((info) => info.kind === "video")).toEqual(STUDIO_KINDS.find((info) => info.kind === "video"));
  });

  it("keeps the built-in options of a kind whose options are not well formed", () => {
    const good = { key: "format", values: ["deep_dive"] };
    const refused: unknown[][] = [
      // names that the plugin fills in itself, or that are no option names at all
      [{ key: "notebook_id", values: ["x"] }],
      [{ key: "source_ids", values: ["x"] }],
      [{ key: "prompt", type: "text", values: [] }],
      [{ key: "language", values: ["en"] }],
      [{ key: "constructor", values: ["x"] }],
      [{ key: "__proto__", values: ["x"] }],
      [{ key: "Format", values: ["x"] }],
      [{ key: "format name", values: ["x"] }],
      [{ key: "format", values: ["deep dive"] }],
      [{ key: "format", values: ["<b>"] }],
      [{ key: "format", values: [] }],
      [{ key: "format", values: ["a", "a"] }],
      [{ key: "format", values: "deep_dive" }],
      [{ key: "format", type: "slider", values: ["a"] }],
      [good, good],
      [good, { key: "review", type: "toggle", values: ["yes"] }],
      [good, { key: "review", type: "toggle", values: ["true", "false"] }],
      [good, { key: "types", type: "several", values: ["a", "b"], defaults: ["c"] }],
      [good, { key: "types", type: "several", values: ["a", "b"], defaults: [] }],
      [good, { key: "minutes", values: ["five"], numeric: true }],
      [good, { key: "style", type: "text", values: [], maxLength: 0 }],
      [good, { key: "style", type: "text", values: [], maxLength: 1_000_000 }],
      [good, { key: "length", values: ["short"], sentWhen: { pace: ["quick"] } }],
      [good, { key: "length", values: ["short"], sentWhen: {} }],
      [good, { key: "length", values: ["short"], shownWhen: { format: [] } }],
      [good, { key: "length", values: ["short"], valueWhen: { long: { format: ["deep_dive"] } } }],
      [good, { key: "length", values: ["short"], label: "Length of it" }],
      Array.from({ length: 17 }, (_, index) => ({ key: "option_" + index, values: ["a"] })),
    ];
    for (const options of refused) {
      const config = parseStudioConfig(kindsOf(options));
      expect(config, JSON.stringify(options)).toEqual({ kinds: {}, labels: {} });
      expect(studioKindsFrom(config).find((info) => info.kind === "audio")).toEqual(STUDIO_KINDS.find((info) => info.kind === "audio"));
    }
    expect(parseStudioConfig({ schemaVersion: 1, kinds: { audio: { options: [{ key: "notebook_id", values: ["x"] }] }, quiz: { options: [{ key: "count", values: ["standard"] }] } } })!.kinds).toEqual({
      quiz: [{ key: "count", values: ["standard"] }],
    });
  });

  it("takes every form of option the dialog knows", () => {
    expect(
      audioOf([
        { key: "format", type: "choice", values: ["deep_dive", "immersive"] },
        { key: "length", values: ["default", "long"], sentWhen: { format: ["deep_dive"] }, valueWhen: { long: { language: ["en", "en-GB"] } } },
        { key: "duration_minutes", values: ["5", "10"], numeric: true, shownWhen: { format: ["immersive"] } },
        { key: "review", type: "toggle", values: ["false"], label: "studio_option_review_notes", desc: "studio_option_review_notes_desc" },
        { key: "voices", type: "several", values: ["one", "two", "three"], defaults: ["one", "two"] },
        { key: "style", type: "text", values: [], maxLength: 4000 },
      ]),
    ).toEqual([
      { key: "format", values: ["deep_dive", "immersive"] },
      { key: "length", values: ["default", "long"], sentWhen: { format: ["deep_dive"] }, valueWhen: { long: { language: ["en", "en-GB"] } } },
      { key: "duration_minutes", values: ["5", "10"], numeric: true, shownWhen: { format: ["immersive"] } },
      { key: "review", type: "toggle", values: ["false"], label: "studio_option_review_notes", desc: "studio_option_review_notes_desc" },
      { key: "voices", type: "several", values: ["one", "two", "three"], defaults: ["one", "two"] },
      { key: "style", type: "text", values: [], maxLength: 4000 },
    ]);
  });

  it("offers a value only with the choices and the language it names", () => {
    const audio = studioKindsFrom(null).find((info) => info.kind === "audio")!;
    const length = audio.options.find((option) => option.key === "length")!;
    expect(optionValues(length, { format: "deep_dive" }, "en")).toEqual(["default", "short", "long"]);
    expect(optionValues(length, { format: "deep_dive" }, "de")).toEqual(["default", "short"]);
    expect(optionValues(length, { format: "brief" }, "en")).toEqual(["default", "short"]);
  });

  it("brings texts for what this version has none for, by language, and falls back to the name", () => {
    const config = parseStudioConfig({
      schemaVersion: 1,
      kinds: {},
      labels: {
        en: { studio_value_roundtable: "Roundtable", studio_option_pace: "Pace", "Bad Key": "x", studio_value_empty: " ", studio_value_long_text: "x".repeat(301) },
        de: { studio_value_roundtable: "Gesprächsrunde" },
        "not a language": { studio_value_roundtable: "x" },
        fr: "Table ronde",
      },
    })!;
    expect(config.labels).toEqual({ en: { studio_value_roundtable: "Roundtable", studio_option_pace: "Pace" }, de: { studio_value_roundtable: "Gesprächsrunde" } });
    expect(configLabel(config, "de", "studio_value_roundtable")).toBe("Gesprächsrunde");
    expect(configLabel(config, "de-AT", "studio_value_roundtable")).toBe("Gesprächsrunde");
    expect(configLabel(config, "de", "studio_option_pace")).toBe("Pace");
    expect(configLabel(config, "zh", "studio_value_roundtable")).toBe("Roundtable");
    expect(configLabel(config, "en", "studio_value_unknown")).toBeUndefined();
    expect(configLabel(config, "constructor", "constructor")).toBeUndefined();
    expect(configLabel(null, "en", "studio_value_roundtable")).toBeUndefined();
    expect(readableId("retro_print")).toBe("Retro print");
    expect(readableId("roundtable")).toBe("Roundtable");
  });
});

describe("reading the Studio config", () => {
  let server: FakeServer;
  beforeEach(async () => {
    server = await startFakeServer();
  });
  afterEach(async () => {
    await server.close();
  });

  it("asks ExtendLM's website for the usual server, and a test server for its own file", () => {
    expect(studioConfigUrl(MCP_SERVER_URL)).toBe(STUDIO_CONFIG_URL);
    expect(STUDIO_CONFIG_URL).toBe("https://extendlm.com/ext/obsidian-studio.json");
    expect(studioConfigUrl(server.resource)).toBe(server.origin + "/ext/obsidian-studio.json");
  });

  it("tells a config from an address without one and from an address that did not answer", async () => {
    const url = studioConfigUrl(server.resource);
    expect(await readStudioConfig(fetchHttp, url)).toEqual({ outcome: "none" });

    server.state.studioConfig = builtIn;
    const read = await readStudioConfig(fetchHttp, url);
    expect(read.outcome).toBe("config");
    expect(read.outcome === "config" && read.config).toEqual(BUILT_IN_STUDIO_CONFIG);
    expect(BUILT_IN_STUDIO_CONFIG.languages).toHaveLength(80);
    expect(BUILT_IN_STUDIO_CONFIG.languageRules).toHaveLength(1);
    expect(read.outcome === "config" && read.data).toEqual(builtIn);

    // The website answers an address it has no file for with its own page.
    server.state.studioConfig = "<!doctype html><html><body>ExtendLM</body></html>";
    expect(await readStudioConfig(fetchHttp, url)).toEqual({ outcome: "none" });
    server.state.studioConfig = { schemaVersion: 99, kinds: {} };
    expect(await readStudioConfig(fetchHttp, url)).toEqual({ outcome: "none" });
    server.state.studioConfig = { schemaVersion: 1, kinds: {}, padding: "x".repeat(STUDIO_CONFIG_MAX_CHARS) };
    expect(await readStudioConfig(fetchHttp, url)).toEqual({ outcome: "none" });
    expect(server.state.studioConfigReads).toBe(5);

    expect(await readStudioConfig(async () => ({ status: 503, headers: {}, text: "" }), url)).toEqual({ outcome: "unreachable" });
    expect(await readStudioConfig(async () => Promise.reject(new Error("offline")), url)).toEqual({ outcome: "unreachable" });
    // Only the file is asked for, and nothing is sent with it.
    const seen: unknown[] = [];
    await readStudioConfig(async (request) => (seen.push(request), { status: 404, headers: {}, text: "" }), url);
    expect(seen).toEqual([{ url, method: "GET", headers: { Accept: "application/json" } }]);
  });

  it("keeps a config until the address says otherwise, and asks twice a day at most", () => {
    const url = "https://extendlm.com/ext/obsidian-studio.json";
    const now = 1_800_000_000_000;
    const data = { schemaVersion: 1, kinds: { audio: { options: [{ key: "format", values: ["deep_dive", "roundtable"] }] } } };
    const config = parseStudioConfig(data)!;
    expect(isStudioConfigDue(undefined, url, now)).toBe(true);

    const kept = afterStudioConfigRead(undefined, url, { outcome: "config", data, config }, now);
    expect(kept).toEqual({ url, checkedAt: now, reached: true, data });
    expect(savedStudioConfig(kept, url)).toEqual(config);
    expect(isStudioConfigDue(kept, url, now + STUDIO_CONFIG_FRESH_MS - 1)).toBe(false);
    expect(isStudioConfigDue(kept, url, now + STUDIO_CONFIG_FRESH_MS)).toBe(true);
    // Another server, or a clock that was set back: ask.
    expect(isStudioConfigDue(kept, "http://127.0.0.1:1/ext/obsidian-studio.json", now + 1)).toBe(true);
    expect(isStudioConfigDue(kept, url, now - 1)).toBe(true);
    expect(savedStudioConfig(kept, "http://127.0.0.1:1/ext/obsidian-studio.json")).toBeNull();

    // No answer: what was read before stays in use, and the address is asked again sooner.
    const offline = afterStudioConfigRead(kept, url, { outcome: "unreachable" }, now + 10);
    expect(offline).toEqual({ url, checkedAt: now + 10, reached: false, data });
    expect(savedStudioConfig(offline, url)).toEqual(config);
    expect(isStudioConfigDue(offline, url, now + 10 + STUDIO_CONFIG_RETRY_MS - 1)).toBe(false);
    expect(isStudioConfigDue(offline, url, now + 10 + STUDIO_CONFIG_RETRY_MS)).toBe(true);
    expect(afterStudioConfigRead(undefined, url, { outcome: "unreachable" }, now)).toEqual({ url, checkedAt: now, reached: false });

    // The file is gone: the built-in options are back.
    const gone = afterStudioConfigRead(kept, url, { outcome: "none" }, now + 20);
    expect(gone).toEqual({ url, checkedAt: now + 20, reached: true });
    expect(savedStudioConfig(gone, url)).toBeNull();
    expect(studioKindsFrom(savedStudioConfig(gone, url))).toEqual(STUDIO_KINDS);

    // A saved file that a later plugin version no longer accepts is not used.
    expect(savedStudioConfig({ url, checkedAt: now, reached: true, data: { schemaVersion: 2, kinds: {} } }, url)).toBeNull();
    expect(savedStudioConfig(undefined, url)).toBeNull();
  });
});
