import { describe, expect, it } from "vitest";

import { citationLines } from "../src/answerText";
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

describe("answers", () => {
  it("lists each cited source once", () => {
    const titles = new Map([["a", "Paper A"], ["b", "Paper B"]]);
    const citations = [
      { number: 2, sourceIds: ["b", "missing"] },
      { number: 1, sourceIds: ["a"] },
      { number: 1, sourceIds: ["a"] },
      { number: 3, sourceIds: ["missing"] },
    ];
    expect(citationLines({ citations }, titles)).toEqual(["[1] Paper A", "[2] Paper B"]);
  });
});
