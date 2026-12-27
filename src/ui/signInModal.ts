import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import { describeError } from "../messages";
import type { HttpSend } from "../mcp/http";
import type { StoredSession } from "../mcp/session";
import { startSignIn, type SignInFlow, type SignInOptions } from "../signIn";

/** Shows the sign-in link, opens the browser, and waits for the answer. Closing it cancels the sign-in. */
export class SignInModal extends Modal {
  private flow: SignInFlow | null = null;
  private settled = false;
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly http: HttpSend,
    private readonly options: SignInOptions,
    private readonly done: (session: StoredSession | null) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("sign_in_title"));
    this.contentEl.addClass("extendlm-sign-in");
    this.contentEl.createEl("p", { text: t("sign_in_instructions") });
    this.statusEl = this.contentEl.createEl("p", { text: t("sign_in_preparing"), cls: "extendlm-muted" });
    void this.start();
  }

  override onClose(): void {
    this.contentEl.empty();
    if (this.settled) return;
    this.settled = true;
    this.flow?.cancel();
    this.done(null);
  }

  private async start(): Promise<void> {
    try {
      const flow = await startSignIn(this.http, this.options);
      if (this.settled) {
        flow.cancel();
        return;
      }
      this.flow = flow;
      this.statusEl?.setText(t("sign_in_waiting"));
      this.contentEl.createEl("p", { text: t("sign_in_other_browser"), cls: "extendlm-muted" });
      const link = this.contentEl.createEl("input", { type: "text", cls: "extendlm-sign-in-link", attr: { readonly: "true", "aria-label": t("sign_in_copy_link") } });
      link.value = flow.url;
      new Setting(this.contentEl)
        .addButton((button) => button.setButtonText(t("sign_in_open_again")).onClick(() => window.open(flow.url)))
        .addButton((button) =>
          button.setButtonText(t("sign_in_copy_link")).onClick(() => {
            void navigator.clipboard.writeText(flow.url).then(() => new Notice(t("sign_in_link_copied")));
          }),
        )
        .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()));
      window.open(flow.url);
      const session = await flow.finished;
      if (this.settled) return;
      this.settled = true;
      this.done(session);
      this.close();
    } catch (error) {
      if (this.settled) return;
      // Stays open so the reason can be read; closing it reports the sign-in as not done.
      this.flow = null;
      this.statusEl?.setText(describeError(error));
    }
  }
}
