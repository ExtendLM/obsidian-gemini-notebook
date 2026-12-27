import type { App } from "obsidian";

import { SESSION_SECRET_ID } from "../config";
import { isRecord, parseJson } from "../mcp/http";
import type { SessionStore, StoredSession } from "../mcp/session";

const TEXT_FIELDS = ["resource", "issuer", "tokenEndpoint", "clientId", "accessToken", "refreshToken"] as const;

/** Keeps the session in Obsidian's secret storage, which is outside the vault's files and so is not synced. */
export class SecretSessionStore implements SessionStore {
  constructor(private readonly app: App) {}

  load(): StoredSession | null {
    const value = parseJson(this.app.secretStorage.getSecret(SESSION_SECRET_ID) ?? "");
    if (!isRecord(value) || typeof value.expiresAt !== "number") return null;
    if (TEXT_FIELDS.some((field) => typeof value[field] !== "string" || !value[field])) return null;
    return value as unknown as StoredSession;
  }

  save(session: StoredSession | null): void {
    this.app.secretStorage.setSecret(SESSION_SECRET_ID, session ? JSON.stringify(session) : "");
  }
}
