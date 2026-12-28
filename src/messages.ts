// What to tell the user for a failure: what happened, and what to do about it. Plan limit notices are the
// server's own words.

import { t, type MessageKey } from "./i18n";
import { isMcpError } from "./mcp/errors";

interface Explanation {
  message: MessageKey;
  help?: MessageKey;
}

const TOOL_EXPLANATIONS: Record<string, Explanation> = {
  note_conflict: { message: "note_conflict" },
  note_stale: { message: "note_stale" },
  extension_disconnected: { message: "error_extension_disconnected", help: "help_extension" },
  bridge_unavailable: { message: "error_extension_disconnected", help: "help_extension" },
  tools_unavailable: { message: "error_extension_update_required", help: "help_update_extension" },
  extension_update_required: { message: "error_extension_update_required", help: "help_update_extension" },
  unsupported_bridge_version: { message: "error_extension_update_required", help: "help_update_extension" },
  mcp_disabled: { message: "error_mcp_disabled", help: "help_mcp_disabled" },
  notebooklm_auth_required: { message: "error_notebooklm_auth_required", help: "help_google" },
  notebook_user_not_found: { message: "error_notebook_user_not_found", help: "help_choose_notebook" },
  notebook_not_found: { message: "error_notebook_not_found", help: "help_choose_notebook" },
  notebooklm_unavailable: { message: "error_notebooklm_unavailable", help: "help_retry_soon" },
  notebooklm_response_invalid: { message: "error_notebooklm_unavailable", help: "help_retry_soon" },
  notebooklm_rate_limited: { message: "error_notebooklm_rate_limited", help: "help_notebook_limits" },
  rate_limited: { message: "error_rate_limited", help: "help_wait" },
  server_busy: { message: "error_server_busy", help: "help_wait" },
  service_draining: { message: "error_server_busy", help: "help_wait" },
  timeout: { message: "error_timeout", help: "help_timeout" },
  outcome_unknown: { message: "error_outcome_unknown", help: "help_timeout" },
  file_too_large: { message: "error_file_too_large" },
  note_too_long: { message: "error_note_too_long", help: "help_as_source" },
  note_needs_text: { message: "error_note_needs_text", help: "help_as_source" },
  source_upload_failed: { message: "error_source_upload_failed", help: "help_source_refused" },
  source_not_ready: { message: "error_source_not_ready", help: "help_wait" },
  source_not_found: { message: "error_source_not_found", help: "help_refresh_sources" },
  all_sources_off: { message: "error_all_sources_off", help: "help_sources_on" },
  chat_failed: { message: "error_chat_failed", help: "help_chat" },
  generation_failed: { message: "error_generation_failed", help: "help_generation" },
  export_failed: { message: "error_export_failed", help: "help_retry_soon" },
  export_not_supported: { message: "error_export_not_supported" },
  artifact_not_found: { message: "error_artifact_not_found" },
  artifact_not_ready: { message: "error_artifact_not_ready", help: "help_wait" },
  host_permission_required: { message: "error_host_permission_required", help: "help_permission" },
};

/** Codes that mean the browser side is not reachable, as opposed to one request going wrong. */
const CONNECTION_CODES = new Set(["extension_disconnected", "bridge_unavailable", "mcp_disabled", "notebooklm_auth_required"]);

export const isConnectionProblem = (error: unknown): boolean => isMcpError(error) && error.kind === "tool" && CONNECTION_CODES.has(error.detail.code ?? "");

/** What happened, in one sentence. */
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
      const known = error.detail.code ? TOOL_EXPLANATIONS[error.detail.code] : undefined;
      return known ? t(known.message) : t("error_tool", { detail: error.detail.code ?? error.message });
    }
  }
};

/** What to do about it; empty when there is nothing useful to add. */
export const errorHelp = (error: unknown): string => {
  if (!isMcpError(error)) return "";
  switch (error.kind) {
    case "sign_in_required":
    case "more_access_required":
      return t("help_sign_in");
    case "rate_limited":
      return t("help_wait");
    case "network":
      return t("help_network");
    case "protocol":
      return t("help_update_plugin");
    case "tool": {
      const help = error.detail.code ? TOOL_EXPLANATIONS[error.detail.code]?.help : undefined;
      return help ? t(help) : "";
    }
    default:
      return "";
  }
};

/** Both in one text, for a notice. */
export const explainError = (error: unknown): string => {
  const help = errorHelp(error);
  return help ? describeError(error) + " " + help : describeError(error);
};

/** An error known only by its code (a saved Studio job), explained the same way. */
export const explainCode = (code: string): string => {
  const known = TOOL_EXPLANATIONS[code];
  if (!known) return t("error_tool", { detail: code });
  return known.help ? t(known.message) + " " + t(known.help) : t(known.message);
};
