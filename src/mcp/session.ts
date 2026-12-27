// The signed-in session: tokens for one MCP server, refreshed when they are about to expire. The server
// rotates refresh tokens and revokes the whole grant when an old one is used again, so refreshes run one at a
// time and the new tokens are stored before anyone uses them.

import { McpError } from "./errors";
import type { HttpSend } from "./http";
import { refreshTokens, revokeGrant, type ServerMetadata, type TokenSet } from "./oauth";

export interface StoredSession extends TokenSet {
  resource: string;
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
}

export interface SessionStore {
  load(): StoredSession | null;
  save(session: StoredSession | null): void;
}

export const sessionFrom = (server: ServerMetadata, clientId: string, tokens: TokenSet): StoredSession => ({
  ...tokens,
  resource: server.resource,
  issuer: server.issuer,
  tokenEndpoint: server.tokenEndpoint,
  revocationEndpoint: server.revocationEndpoint,
  clientId,
});

/** Refresh this long before the access token expires. */
const REFRESH_AHEAD_MS = 60_000;

export class Session {
  private current: StoredSession | null;
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly http: HttpSend,
    private readonly store: SessionStore,
    private readonly resourceUrl: string,
    private readonly now: () => number = Date.now,
  ) {
    const stored = store.load();
    // Tokens are only ever sent to the server they were issued for.
    this.current = stored && stored.resource === resourceUrl ? stored : null;
  }

  isSignedIn(): boolean {
    return this.current !== null;
  }

  scope(): string {
    return this.current?.scope ?? "";
  }

  clientId(): string | undefined {
    return this.current?.clientId;
  }

  adopt(session: StoredSession): void {
    if (session.resource !== this.resourceUrl) throw new McpError("protocol", "The session belongs to another server");
    this.current = session;
    this.store.save(session);
  }

  async accessToken(forceRefresh = false): Promise<string> {
    const session = this.current;
    if (!session) throw new McpError("sign_in_required", "Not signed in");
    if (!forceRefresh && session.expiresAt - this.now() > REFRESH_AHEAD_MS) return session.accessToken;
    this.refreshing ??= this.refresh(session).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refresh(session: StoredSession): Promise<string> {
    try {
      const tokens = await refreshTokens(this.http, session, session.clientId, session.refreshToken, this.now());
      const next: StoredSession = { ...session, ...tokens, scope: tokens.scope || session.scope };
      this.current = next;
      this.store.save(next);
      return next.accessToken;
    } catch (error) {
      if (error instanceof McpError && error.kind === "sign_in_required") this.forget();
      throw error;
    }
  }

  /** Drops the tokens without telling the server (it already ended the session). */
  forget(): void {
    this.current = null;
    this.store.save(null);
  }

  async signOut(): Promise<void> {
    const session = this.current;
    this.forget();
    if (session?.revocationEndpoint) await revokeGrant(this.http, session.revocationEndpoint, session.clientId, session.refreshToken);
  }
}
