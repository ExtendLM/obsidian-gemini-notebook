// What to tell the user for a failure. Plan limit notices are the server's own words.

import { t, type MessageKey } from "./i18n";
import { isMcpError } from "./mcp/errors";

const TOOL_MESSAGES: Record<string, MessageKey> = {
  extension_disconnected: "error_extension_disconnected",
  bridge_unavailable: "error_extension_disconnected",
  tools_unavailable: "error_extension_update_required",
  extension_update_required: "error_extension_update_required",
  mcp_disabled: "error_mcp_disabled",
  notebooklm_auth_required: "error_notebooklm_auth_required",
  notebook_user_not_found: "error_notebook_user_not_found",
  notebook_not_found: "error_notebook_not_found",
  server_busy: "error_server_busy",
  timeout: "error_timeout",
  file_too_large: "error_file_too_large",
  note_too_long: "error_note_too_long",
};

export const describeError = (error: unknown): string => {
  if (!isMcpError(error)) return t("error_tool", { detail: error instanceof Error ? error.message : String(error) });
  switch (error.kind) {
    case "sign_in_required":
      return t("error_sign_in_required");
    case "more_access_required":
      return t("error_more_access_required");
    case "rate_limited":
      return t("error_rate_limited");
    case "network":
      return t("error_network");
    case "cancelled":
      return t("error_cancelled");
    case "plan_limit":
      return error.message;
    case "protocol":
      return t("error_protocol", { detail: error.message });
    case "tool": {
      const key = error.detail.code ? TOOL_MESSAGES[error.detail.code] : undefined;
      return key ? t(key) : t("error_tool", { detail: error.detail.code ?? error.message });
    }
  }
};
