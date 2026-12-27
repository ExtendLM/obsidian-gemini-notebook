// One error type for everything the server or the connection can refuse, so the UI maps "kind" (and a tool's
// "code") to a message instead of showing protocol text.

export type McpErrorKind =
  | "sign_in_required"
  | "more_access_required"
  | "rate_limited"
  | "network"
  | "protocol"
  | "tool"
  | "plan_limit"
  | "cancelled";

export interface McpErrorDetail {
  /** The tool's error code, such as extension_disconnected. */
  code?: string;
  retryable?: boolean;
  /** The complete scope list the server asks for (more_access_required). */
  scope?: string;
  retryAfterSeconds?: number;
  status?: number;
}

export class McpError extends Error {
  constructor(
    readonly kind: McpErrorKind,
    message: string,
    readonly detail: McpErrorDetail = {},
  ) {
    super(message);
    this.name = "McpError";
  }
}

export const isMcpError = (error: unknown): error is McpError => error instanceof McpError;
