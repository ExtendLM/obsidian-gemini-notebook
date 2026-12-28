import { setIcon } from "obsidian";

import { t } from "../i18n";
import type ExtendLMPlugin from "../main";

/**
 * A link that says which sources are in use ("Sources: all", "Sources: 3 of 5") and opens the dialog that
 * chooses them. "done" is called when the choice changed.
 */
export const renderSourcesLink = (container: HTMLElement, plugin: ExtendLMPlugin, done?: () => void): HTMLElement => {
  const link = container.createEl("button", { cls: "extendlm-sources-link", attr: { title: t("sources_select_tip") } });
  setIcon(link.createSpan({ cls: "extendlm-button-icon" }), "list-checks");
  link.createSpan({ cls: "extendlm-sources-link-text", text: plugin.sourcesLinkText() });
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void plugin
      .chooseSources()
      .then((changed) => (changed ? done?.() : undefined))
      .catch((error: unknown) => plugin.report(error));
  });
  return link;
};
