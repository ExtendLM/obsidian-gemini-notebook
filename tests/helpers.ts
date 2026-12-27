// What the tests share: an HTTP function for the fake server, and a signed-in API against it.

import { ExtendLMApi } from "../src/mcp/api";
import { McpClient } from "../src/mcp/client";
import type { HttpSend } from "../src/mcp/http";
import { randomToken } from "../src/mcp/pkce";
import { Session, type StoredSession } from "../src/mcp/session";
import { startSignIn } from "../src/signIn";
import { approve, type FakeServer } from "./fakeServer.mjs";

export const ALL_SCOPES =
  "notebooks:read notebooks:write sources:read sources:write notes:read notes:write chat:read chat:write artifacts:read artifacts:create artifacts:write exports:create exports:download tasks:read tasks:write";

export const fetchHttp: HttpSend = async (request) => {
  const headers: Record<string, string> = { ...(request.headers ?? {}) };
  if (request.contentType) headers["Content-Type"] = request.contentType;
  const response = await fetch(request.url, { method: request.method, headers, body: request.body });
  const seen: Record<string, string> = {};
  response.headers.forEach((value, key) => (seen[key.toLowerCase()] = value));
  if (request.binary) return { status: response.status, headers: seen, text: "", bytes: await response.arrayBuffer() };
  return { status: response.status, headers: seen, text: await response.text() };
};

/** Signs in to the fake server (its approval page is answered for us) and returns an API that waits no time between polls. */
export const signedInApi = async (server: FakeServer, scope = ALL_SCOPES): Promise<ExtendLMApi> => {
  let saved: StoredSession | null = null;
  const flow = await startSignIn(fetchHttp, { resourceUrl: server.resource, clientName: "Test", scope, pageText: { done: "ok", refused: "no" } });
  await approve(flow.url);
  const session = new Session(fetchHttp, { load: () => saved, save: (next) => void (saved = next) }, server.resource);
  session.adopt(await flow.finished);
  return new ExtendLMApi(new McpClient(fetchHttp, server.resource, session, async () => undefined), fetchHttp, () => randomToken(18));
};
