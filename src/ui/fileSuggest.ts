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
