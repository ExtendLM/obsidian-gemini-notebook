import { AbstractInputSuggest, FuzzySuggestModal, TFile, TFolder, type App } from "obsidian";

import { t } from "../i18n";
import { validFolder } from "../obsidian/noteFiles";

class FileModal extends FuzzySuggestModal<TFile> {
  private settled = false;

  constructor(
    app: App,
    placeholder: string,
    private readonly files: TFile[],
    private readonly done: (file: TFile | null) => void,
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.settle(file);
  }

  override onClose(): void {
    // Obsidian closes the modal before it reports the choice, so "nothing chosen" waits a tick.
    window.setTimeout(() => this.settle(null), 0);
  }

  private settle(file: TFile | null): void {
    if (this.settled) return;
    this.settled = true;
    this.done(file);
  }
}

/** Lets the user pick one vault file among those the filter accepts, most recently changed first. */
export const pickVaultFile = (app: App, placeholder: string, accept: (file: TFile) => boolean): Promise<TFile | null> =>
  new Promise((resolve) => {
    const files = app.vault
      .getFiles()
      .filter(accept)
      .sort((a, b) => b.stat.mtime - a.stat.mtime);
    new FileModal(app, placeholder, files, resolve).open();
  });

interface FolderOffer {
  path: string;
  /** No folder has this name yet: it is made when something is saved there. */
  create: boolean;
}

/**
 * Suggests the vault's folders under a text field, and the typed name as a folder to create when the vault
 * has none like it, so a vault without folders still has something to choose.
 */
export class FolderSuggest extends AbstractInputSuggest<FolderOffer> {
  constructor(
    app: App,
    private readonly input: HTMLInputElement,
  ) {
    super(app, input);
  }

  protected getSuggestions(query: string): FolderOffer[] {
    const typed = query.trim().replace(/^\/+|\/+$/g, "");
    const wanted = typed.toLowerCase();
    const offers: FolderOffer[] = this.app.vault
      .getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder && !file.isRoot() && file.path.toLowerCase().includes(wanted))
      .slice(0, 50)
      .map((folder) => ({ path: folder.path, create: false }));
    if (typed && validFolder(typed) && !offers.some((offer) => offer.path.toLowerCase() === wanted)) offers.push({ path: typed, create: true });
    return offers;
  }

  override renderSuggestion(offer: FolderOffer, el: HTMLElement): void {
    el.setText(offer.create ? t("folder_create", { folder: offer.path }) : offer.path);
  }

  override selectSuggestion(offer: FolderOffer): void {
    this.setValue(offer.path);
    this.input.dispatchEvent(new Event("input"));
    this.close();
  }
}

/** The most folders the list shows at once: typing narrows it. */
const MAX_FOLDER_OFFERS = 300;

/** The vault's folders by path, without the vault's top folder. */
export const vaultFolders = (app: App): string[] =>
  app.vault
    .getAllFolders(false)
    .map((folder) => folder.path)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

/**
 * A search field that works as a select of the vault's folders: clicked, it lists all of them; typing narrows
 * the list to the folders that have the typed text in their path. Only a folder that exists is offered. The
 * vault is read every time the list shows, so a folder that was just made is in it.
 */
export class ExistingFolderSuggest extends AbstractInputSuggest<string> {
  /** The folder the field holds as a choice: with it in the field the list is whole, as a select's is. */
  private chosen: string;

  constructor(
    app: App,
    private readonly input: HTMLInputElement,
  ) {
    super(app, input);
    this.chosen = input.value;
    this.limit = MAX_FOLDER_OFFERS;
    // After a pick the field keeps the focus: a click on it shows the list again, as the first one did.
    input.addEventListener("click", () => input.dispatchEvent(new Event("focus")));
  }

  protected getSuggestions(query: string): string[] {
    const folders = vaultFolders(this.app);
    const typed = query
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .toLowerCase();
    // A choice in the field is not a search: the whole list shows.
    if (!typed || query === this.chosen) return folders;
    return folders.filter((path) => path.toLowerCase().includes(typed));
  }

  override renderSuggestion(folder: string, el: HTMLElement): void {
    el.setText(folder);
    el.toggleClass("extendlm-chosen-folder", folder === this.chosen);
  }

  override selectSuggestion(folder: string): void {
    this.chosen = folder;
    this.setValue(folder);
    this.input.dispatchEvent(new Event("input"));
    this.close();
  }
}
