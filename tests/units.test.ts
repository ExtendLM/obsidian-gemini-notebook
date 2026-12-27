import { describe, expect, it } from "vitest";

import { setLocale, t, tCount } from "../src/i18n";
import de from "../src/locales/de";
import en from "../src/locales/en";
import es from "../src/locales/es";
import fr from "../src/locales/fr";
import zh from "../src/locales/zh";
import { isAllowedServerUrl } from "../src/mcp/http";
import { codeChallenge, randomToken } from "../src/mcp/pkce";
import { sseDataPayloads } from "../src/mcp/sse";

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
