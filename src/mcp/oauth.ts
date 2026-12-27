// OAuth for the ExtendLM MCP server: discovery, registering this install as a public client, the
// authorization link (PKCE), and the token calls. No user interface and no storage here.

import { McpError } from "./errors";
import { isAllowedServerUrl, isRecord, parseJson, type HttpSend } from "./http";

export interface ServerMetadata {
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
  revocationEndpoint?: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** Unix milliseconds. */
  expiresAt: number;
  scope: string;
}

const protocolError = (message: string, status?: number): McpError => new McpError("protocol", message, { status });

const getJson = async (http: HttpSend, url: string): Promise<Record<string, unknown>> => {
  const response = await http({ url, method: "GET", headers: { Accept: "application/json" } });
  const body = parseJson(response.text);
  if (response.status !== 200 || !isRecord(body)) throw protocolError("Server metadata is unavailable: " + url, response.status);
  return body;
};

const endpoint = (metadata: Record<string, unknown>, field: string, issuerOrigin: string): string => {
  const value = metadata[field];
  if (!isAllowedServerUrl(value) || new URL(value).origin !== issuerOrigin) throw protocolError("Server metadata has no valid " + field);
  return value;
};

/** Reads the MCP server's metadata and its authorization server's, and checks they belong together. */
export const discoverServer = async (http: HttpSend, resourceUrl: string): Promise<ServerMetadata> => {
  if (!isAllowedServerUrl(resourceUrl)) throw protocolError("The MCP server address is not valid");
  const resource = new URL(resourceUrl);
  const protectedResource = await getJson(http, resource.origin + "/.well-known/oauth-protected-resource" + resource.pathname);
  if (protectedResource.resource !== resourceUrl) throw protocolError("The server describes a different MCP resource");
  const servers = protectedResource.authorization_servers;
  const issuer: unknown = Array.isArray(servers) ? servers[0] : undefined;
  if (!isAllowedServerUrl(issuer)) throw protocolError("The server names no authorization server");
  const issuerUrl = new URL(issuer);
  const issuerPath = issuerUrl.pathname === "/" ? "" : issuerUrl.pathname;
  const metadata = await getJson(http, issuerUrl.origin + "/.well-known/oauth-authorization-server" + issuerPath);
  if (metadata.issuer !== issuer) throw protocolError("The authorization server describes a different issuer");
  const methods = metadata.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256")) throw protocolError("The authorization server does not support PKCE");
  const revocation = metadata.revocation_endpoint;
  return {
    resource: resourceUrl,
    issuer,
    authorizationEndpoint: endpoint(metadata, "authorization_endpoint", issuerUrl.origin),
    tokenEndpoint: endpoint(metadata, "token_endpoint", issuerUrl.origin),
    registrationEndpoint: endpoint(metadata, "registration_endpoint", issuerUrl.origin),
    revocationEndpoint: isAllowedServerUrl(revocation) && new URL(revocation).origin === issuerUrl.origin ? revocation : undefined,
  };
};

/** Registers this install as a public client. The redirect has no port: the server accepts any loopback port. */
export const registerClient = async (http: HttpSend, server: ServerMetadata, clientName: string, redirectUri: string, scope: string): Promise<string> => {
  const response = await http({
    url: server.registrationEndpoint,
    method: "POST",
    contentType: "application/json",
    headers: { Accept: "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
      scope,
    }),
  });
  const body = parseJson(response.text);
  const clientId = isRecord(body) ? body.client_id : undefined;
  if (response.status === 429) throw new McpError("rate_limited", "Too many registrations", { status: 429 });
  if ((response.status !== 201 && response.status !== 200) || typeof clientId !== "string" || !clientId) {
    throw protocolError("The server refused to register this app", response.status);
  }
  return clientId;
};

export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  scope: string;
}

export const authorizationUrl = (server: ServerMetadata, request: AuthorizationRequest): string => {
  const url = new URL(server.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", request.clientId);
  url.searchParams.set("redirect_uri", request.redirectUri);
  url.searchParams.set("code_challenge", request.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", request.state);
  url.searchParams.set("scope", request.scope);
  url.searchParams.set("resource", server.resource);
  return url.toString();
};

/** The authorization code from the redirect, after checking it answers this request. */
export const readCallback = (params: URLSearchParams, expectedState: string, issuer: string): string => {
  if (params.get("state") !== expectedState) throw protocolError("The sign-in answer does not belong to this request");
  const issuerParam = params.get("iss");
  if (issuerParam !== null && issuerParam !== issuer) throw protocolError("The sign-in answer came from another server");
  const error = params.get("error");
  if (error) throw new McpError(error === "access_denied" ? "cancelled" : "protocol", params.get("error_description") || error, { code: error });
  const code = params.get("code");
  if (!code) throw protocolError("The sign-in answer has no code");
  return code;
};

const tokenRequest = async (http: HttpSend, server: Pick<ServerMetadata, "tokenEndpoint" | "resource">, fields: Record<string, string>, now: number): Promise<TokenSet> => {
  const response = await http({
    url: server.tokenEndpoint,
    method: "POST",
    contentType: "application/x-www-form-urlencoded",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({ ...fields, resource: server.resource }).toString(),
  });
  const body = parseJson(response.text);
  if (response.status === 200 && isRecord(body) && typeof body.access_token === "string" && typeof body.refresh_token === "string") {
    const lifetime = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 300;
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: now + lifetime * 1000,
      scope: typeof body.scope === "string" ? body.scope : "",
    };
  }
  const code = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
  // The grant is gone (revoked, expired, or MCP was switched off): only signing in again helps.
  if (response.status >= 400 && response.status < 500 && response.status !== 429) throw new McpError("sign_in_required", code ?? "The session ended", { code, status: response.status });
  throw new McpError(response.status === 429 ? "rate_limited" : "network", code ?? "The token request failed", { code, status: response.status });
};

export const exchangeCode = (
  http: HttpSend,
  server: ServerMetadata,
  request: { clientId: string; redirectUri: string; code: string; verifier: string },
  now: number,
): Promise<TokenSet> =>
  tokenRequest(http, server, { grant_type: "authorization_code", code: request.code, redirect_uri: request.redirectUri, client_id: request.clientId, code_verifier: request.verifier }, now);

export const refreshTokens = (http: HttpSend, server: Pick<ServerMetadata, "tokenEndpoint" | "resource">, clientId: string, refreshToken: string, now: number): Promise<TokenSet> =>
  tokenRequest(http, server, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }, now);

/** Ends the grant on the server. Failures are ignored: the tokens are dropped locally either way. */
export const revokeGrant = async (http: HttpSend, revocationEndpoint: string, clientId: string, refreshToken: string): Promise<void> => {
  try {
    await http({
      url: revocationEndpoint,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token", client_id: clientId }).toString(),
    });
  } catch {
    // Offline: nothing more to do.
  }
};
