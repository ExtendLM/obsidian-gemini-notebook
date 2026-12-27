import { AbstractInputSuggest, FuzzySuggestModal, TFile, TFolder, type App } from "obsidian";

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

/** Suggests the vault's folders under a text field. */
export class FolderSuggest extends AbstractInputSuggest<TFolder> {
  constructor(
    app: App,
    private readonly input: HTMLInputElement,
  ) {
    super(app, input);
  }

  protected getSuggestions(query: string): TFolder[] {
    const wanted = query.trim().toLowerCase();
    return this.app.vault
      .getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder && !file.isRoot() && file.path.toLowerCase().includes(wanted))
      .slice(0, 50);
  }

  override renderSuggestion(folder: TFolder, el: HTMLElement): void {
    el.setText(folder.path);
  }

  override selectSuggestion(folder: TFolder): void {
    this.setValue(folder.path);
    this.input.dispatchEvent(new Event("input"));
    this.close();
  }
}
