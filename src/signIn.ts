// Signing in: the user approves access in their browser, and the browser hands the answer to a listener on
// this computer (127.0.0.1, a free port, open only while the sign-in runs). Desktop only: it needs Node's http.

import { createServer } from "http";

import { McpError } from "./mcp/errors";
import type { HttpSend } from "./mcp/http";
import { authorizationUrl, discoverServer, exchangeCode, readCallback, registerClient } from "./mcp/oauth";
import { codeChallenge, randomToken } from "./mcp/pkce";
import { sessionFrom, type StoredSession } from "./mcp/session";

const CALLBACK_PATH = "/callback";
/** Registered without a port: the server accepts any port on this host for a native app. */
const REGISTERED_REDIRECT = "http://127.0.0.1" + CALLBACK_PATH;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export interface SignInOptions {
  resourceUrl: string;
  clientName: string;
  scope: string;
  /** An existing registration to approve again (more access for the same account). */
  clientId?: string;
  /** What the browser tab shows after the answer arrived: plain text, shown as is. */
  pageText: { done: string; refused: string };
}

export interface SignInFlow {
  /** The link to open in the browser where ExtendLM is signed in. */
  url: string;
  finished: Promise<StoredSession>;
  cancel(): void;
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const page = (text: string): string =>
  '<!doctype html><html><head><meta charset="utf-8"><title>ExtendLM</title></head>' +
  '<body style="font-family: system-ui, sans-serif; margin: 15vh auto; max-width: 32rem; text-align: center; font-size: 1.1rem">' +
  "<p>" + escapeHtml(text) + "</p></body></html>";

interface CallbackListener {
  port: number;
  params: Promise<URLSearchParams>;
  cancel(): void;
}

const listenForCallback = (pageFor: (params: URLSearchParams) => string): Promise<CallbackListener> =>
  new Promise((resolveListener, rejectListener) => {
    let settle: { resolve: (params: URLSearchParams) => void; reject: (error: Error) => void } | null = null;
    const params = new Promise<URLSearchParams>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // A cancelled sign-in nobody is waiting for must not surface as an unhandled rejection.
    params.catch(() => undefined);
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET" || url.pathname !== CALLBACK_PATH) {
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("Not found");
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(page(pageFor(url.searchParams)));
      finish(() => settle?.resolve(url.searchParams));
    });
    const timer = window.setTimeout(() => finish(() => settle?.reject(new McpError("cancelled", "The sign-in timed out"))), SIGN_IN_TIMEOUT_MS);
    const finish = (deliver: () => void): void => {
      window.clearTimeout(timer);
      server.close();
      deliver();
      settle = null;
    };
    server.once("error", (error) => rejectListener(new McpError("network", "Could not listen for the sign-in answer: " + error.message)));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        rejectListener(new McpError("network", "Could not listen for the sign-in answer"));
        return;
      }
      resolveListener({
        port: address.port,
        params,
        cancel: () => finish(() => settle?.reject(new McpError("cancelled", "The sign-in was cancelled"))),
      });
    });
  });

/** Prepares a sign-in and returns its link; "finished" settles when the browser comes back (or on cancel). */
export const startSignIn = async (http: HttpSend, options: SignInOptions): Promise<SignInFlow> => {
  const server = await discoverServer(http, options.resourceUrl);
  const state = randomToken(16);
  const listener = await listenForCallback((params) => (params.get("state") === state && params.get("code") ? options.pageText.done : options.pageText.refused));
  try {
    const redirectUri = "http://127.0.0.1:" + listener.port + CALLBACK_PATH;
    const clientId = options.clientId ?? (await registerClient(http, server, options.clientName, REGISTERED_REDIRECT, options.scope));
    const verifier = randomToken(32);
    const url = authorizationUrl(server, { clientId, redirectUri, challenge: await codeChallenge(verifier), state, scope: options.scope });
    const finished = listener.params.then(async (params) => {
      const code = readCallback(params, state, server.issuer);
      return sessionFrom(server, clientId, await exchangeCode(http, server, { clientId, redirectUri, code, verifier }, Date.now()));
    });
    finished.catch(() => undefined);
    return { url, finished, cancel: () => listener.cancel() };
  } catch (error) {
    listener.cancel();
    throw error;
  }
};
