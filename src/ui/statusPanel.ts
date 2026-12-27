// The sidebar's status area: whether the plugin is signed in and can reach the browser, what it is doing right
// now, and, when something is wrong, what to do about it.

import { setIcon } from "obsidian";

import { EXTENSION_URL, SETUP_GUIDE_URL } from "../config";
import { t, tCount, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import type { ConnectionState } from "../main";
import { describeError, errorHelp } from "../messages";

const LABELS: Record<ConnectionState, MessageKey> = {
  signed_out: "status_signed_out",
  unknown: "status_checking",
  checking: "status_checking",
  connected: "status_connected",
  disconnected: "status_disconnected",
  error: "status_unreachable",
};

export const renderStatus = (el: HTMLElement, plugin: ExtendLMPlugin): void => {
  el.empty();
  const { connection, error, activity } = plugin.status;
  el.className = "extendlm-status is-" + connection;

  const row = el.createDiv({ cls: "extendlm-status-row" });
  row.createSpan({ cls: "extendlm-status-dot" });
  row.createSpan({ cls: "extendlm-status-text", text: t(LABELS[connection]) });
  if (connection !== "signed_out" && connection !== "checking") {
    const again = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("status_check_again") } });
    setIcon(again, "refresh-cw");
    again.addEventListener("click", () => void plugin.checkStatus());
  }

  if (connection === "signed_out") {
    el.createDiv({ cls: "extendlm-muted", text: t("chat_signed_out") + " " + t("chat_requires_extension") });
    const actions = el.createDiv({ cls: "extendlm-status-actions" });
    const signIn = actions.createEl("button", { cls: "mod-cta", text: t("command_sign_in") });
    signIn.addEventListener("click", () => void plugin.signIn());
    actions.createEl("a", { text: t("chat_get_extension"), href: EXTENSION_URL });
    actions.createEl("a", { text: t("status_setup_guide"), href: SETUP_GUIDE_URL });
  } else if (connection === "disconnected" || connection === "error") {
    // What exactly is wrong, when it is more specific than the label, and what to do.
    const specific = error ? describeError(error) : "";
    if (specific && specific !== t(LABELS[connection]) + ".") el.createDiv({ cls: "extendlm-status-problem", text: specific });
    el.createDiv({ cls: "extendlm-muted", text: (error ? errorHelp(error) : "") || t("help_extension") });
    const actions = el.createDiv({ cls: "extendlm-status-actions" });
    actions.createEl("a", { text: t("status_setup_guide"), href: SETUP_GUIDE_URL });
  }

  if (activity) el.createDiv({ cls: "extendlm-status-activity", text: activity });
  const pending = plugin.tracker.pending().length;
  if (pending > 0) el.createDiv({ cls: "extendlm-status-activity", text: tCount("status_studio_pending", pending) });
};
