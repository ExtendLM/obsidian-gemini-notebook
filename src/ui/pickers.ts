import { FuzzySuggestModal, SuggestModal, type App } from "obsidian";

import { t, tCount } from "../i18n";
import type { Account, Notebook } from "../mcp/api";

/** The account's email when the user shares emails with MCP apps, otherwise its number in the browser. */
export const accountLabel = (account: Pick<Account, "authUserId" | "email">): string =>
  account.email ?? t("pick_account_number", { number: Number(account.authUserId) + 1 });

class AccountModal extends SuggestModal<Account> {
  private settled = false;

  constructor(
    app: App,
    private readonly accounts: Account[],
    private readonly done: (account: Account | null) => void,
  ) {
    super(app);
    this.setPlaceholder(t("pick_account_placeholder"));
  }

  getSuggestions(query: string): Account[] {
    const wanted = query.trim().toLowerCase();
    return this.accounts.filter((account) => accountLabel(account).toLowerCase().includes(wanted));
  }

  renderSuggestion(account: Account, el: HTMLElement): void {
    el.setText(accountLabel(account));
  }

  onChooseSuggestion(account: Account): void {
    this.settle(account);
  }

  override onClose(): void {
    // Obsidian closes the modal before it reports the choice, so "nothing chosen" waits a tick.
    window.setTimeout(() => this.settle(null), 0);
  }

  private settle(account: Account | null): void {
    if (this.settled) return;
    this.settled = true;
    this.done(account);
  }
}

/** The picker's first entry; choosing it means "make a new notebook". */
export const NEW_NOTEBOOK: Notebook = Object.freeze({ id: "", title: "", emoji: "", sourceCount: 0 });

class NotebookModal extends FuzzySuggestModal<Notebook> {
  private settled = false;

  constructor(
    app: App,
    private readonly notebooks: Notebook[],
    private readonly done: (notebook: Notebook | null) => void,
  ) {
    super(app);
    this.setPlaceholder(t("pick_notebook_placeholder"));
  }

  getItems(): Notebook[] {
    return [NEW_NOTEBOOK, ...this.notebooks];
  }

  getItemText(notebook: Notebook): string {
    if (notebook === NEW_NOTEBOOK) return "+ " + t("pick_notebook_new");
    const title = (notebook.emoji ? notebook.emoji + " " : "") + (notebook.title || t("notebook_untitled"));
    return title + "  ·  " + tCount("pick_notebook_sources", notebook.sourceCount);
  }

  onChooseItem(notebook: Notebook): void {
    this.settle(notebook);
  }

  override onClose(): void {
    window.setTimeout(() => this.settle(null), 0);
  }

  private settle(notebook: Notebook | null): void {
    if (this.settled) return;
    this.settled = true;
    this.done(notebook);
  }
}

export const pickAccount = (app: App, accounts: Account[]): Promise<Account | null> =>
  new Promise((resolve) => new AccountModal(app, accounts, resolve).open());

export const pickNotebook = (app: App, notebooks: Notebook[]): Promise<Notebook | null> =>
  new Promise((resolve) => new NotebookModal(app, notebooks, resolve).open());

type MapChoice = { id: string; title: string };

export const pickMindMap = (app: App, maps: MapChoice[]): Promise<MapChoice | null> =>
  new Promise((resolve) => {
    const picker = new class extends FuzzySuggestModal<MapChoice> {
      getItems(): MapChoice[] { return maps; }
      getItemText(map: MapChoice): string { return map.title || t("notebook_untitled"); }
      onChooseItem(map: MapChoice): void { resolve(map); }
      override onClose(): void { window.setTimeout(() => resolve(null), 0); }
    }(app);
    picker.setPlaceholder(t("canvas_save"));
    picker.open();
  });
