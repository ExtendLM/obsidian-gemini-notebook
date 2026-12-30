import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import type { NoteChange, SyncDirection } from "../linkedNotes";
import { folderCounts, isUnderFolder, listed, orderIn, ordersFor, typeCounts, type Listed, type ListOrder, type ListView } from "../listView";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";
import { renderTypeAndOrder } from "./listControls";

interface ImportChoice {
  ids: string[];
  folder: string;
}

/** One row of the dialog. */
export interface ImportItem {
  id: string;
  title: string;
  /** A quieter note after the title, such as what kind of item it is. */
  detail?: string;
  /** What the list can be narrowed to, and when the item was made, for a dialog that offers types and orders. */
  type?: string;
  date?: number;
  /** The vault folder a file lies in ("" is the top folder), for a dialog that lists files: it offers the folders. */
  folder?: string;
}

/** The choice "every folder" in the list of folders: no vault path begins with a slash. */
const ALL_FOLDERS = "/";

export interface SyncChoice {
  change: NoteChange;
  direction: SyncDirection;
}

/** The dialog's own words, when it lists something other than the notebook's notes. */
export interface ImportWords {
  title: string;
  desc: string;
  /** Said when nothing is selected. */
  choose: string;
  /** The line that counts the selection; {count} is filled in. */
  selected: (count: number) => string;
  /** The button that goes ahead; "Import" without it. */
  button?: string;
  /** With this the dialog has a list of types and a list of orders; it names a type. */
  typeLabel?: (type: string) => string;
  typeTip?: string;
  /** The type and the order the dialog starts with: the ones of the list it was opened from. */
  view?: { type: string; order: string };
  /** Nothing is saved into the vault: the dialog has no folder to ask for. */
  noFolder?: boolean;
}

/** A list is drawn up to this many rows; the search narrows a longer one. */
const MAX_ROWS = 300;

class ImportModal extends Modal {
  constructor(
    app: App,
    private notebook: string,
    private notes: ImportItem[],
    private folder: string,
    private finish: (choice: ImportChoice | null) => void,
    private words: ImportWords = { title: t("notes_import"), desc: t("notes_import_desc", { notebook }), choose: t("notes_choose"), selected: (count) => t("notes_selected", { count }) },
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.words.title);
    // The list scrolls by itself; what is above and below it stays in place.
    this.modalEl.addClass("extendlm-list-modal");
    const el = this.contentEl;
    el.createEl("p", { text: this.words.desc });
    if (!this.words.noFolder) {
      new Setting(el).setName(t("generate_folder")).setDesc(t("folder_hint")).addText((input) => {
        input.setPlaceholder(t("folder_top")).setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, input.inputEl);
      });
    }
    const selected = new Set<string>();
    const filter = el.createEl("input", { type: "search", cls: "extendlm-prompt-input", placeholder: t("notes_filter") });
    // The rows as a list sees them. Without types and orders the dialog shows them as they came, by title only.
    const read = (note: ImportItem): Listed => ({ title: note.title, type: note.type ?? "", date: note.date });
    const typeLabel = this.words.typeLabel;
    const orders: ListOrder[] = typeLabel ? ordersFor(this.notes.map(read)) : ["original"];
    const types = typeCounts(this.notes, read);
    const start = this.words.view;
    const view: ListView = { query: "", type: start && types.has(start.type) ? start.type : "", order: orderIn(start?.order, orders) };
    const viewRow = typeLabel ? el.createDiv({ cls: "extendlm-list-row extendlm-import-view" }) : null;
    // A list of files can be narrowed to a folder, its subfolders included. Null shows every folder.
    const folders = folderCounts(this.notes.flatMap((note) => (note.folder === undefined ? [] : [note.folder])));
    let inFolder: string | null = null;
    const controls = new Setting(el);
    const list = el.createDiv({ cls: "extendlm-note-list" });
    const footer = new Setting(el);
    const update = (): void => { footer.setName(this.words.selected(selected.size)); };
    const visible = (): ImportItem[] => {
      const chosen = inFolder;
      const within = chosen === null ? this.notes : this.notes.filter((note) => note.folder !== undefined && isUnderFolder(note.folder, chosen));
      return listed(within, read, { ...view, query: filter.value });
    };
    const render = (): void => {
      list.empty();
      const shown = visible();
      for (const note of shown.slice(0, MAX_ROWS)) {
        const row = list.createEl("label", { cls: "extendlm-import-row" });
        const box = row.createEl("input", { type: "checkbox" });
        box.checked = selected.has(note.id);
        box.addEventListener("change", () => {
          if (box.checked) selected.add(note.id);
          else selected.delete(note.id);
          update();
        });
        row.createSpan({ cls: "extendlm-import-title", text: note.title || t("notebook_untitled") });
        if (note.detail) row.createSpan({ cls: "extendlm-muted extendlm-import-detail", text: note.detail });
      }
      if (shown.length > MAX_ROWS) list.createDiv({ cls: "extendlm-muted extendlm-list-hint", text: t("list_more", { count: shown.length - MAX_ROWS }) });
      update();
    };
    controls.addButton((button) => button.setButtonText(t("notes_select_all")).onClick(() => {
      for (const note of visible()) selected.add(note.id);
      render();
    })).addButton((button) => button.setButtonText(t("notes_clear")).onClick(() => {
      selected.clear();
      render();
    }));
    filter.addEventListener("input", render);
    if (viewRow && typeLabel) {
      renderTypeAndOrder(viewRow, {
        view,
        total: this.notes.length,
        types,
        typeLabel,
        typeTip: this.words.typeTip ?? t("studio_filter_tip"),
        orders,
        changed: render,
        between: (row) => {
          if (folders.size === 0) return;
          const select = row.createEl("select", { cls: "dropdown extendlm-list-folder", attr: { "aria-label": t("list_folder_tip") } });
          select.createEl("option", { value: ALL_FOLDERS, text: t("list_folder_all") + " (" + this.notes.length + ")" });
          for (const [path, count] of folders) select.createEl("option", { value: path, text: (path || t("folder_top")) + " (" + count + ")" });
          select.value = ALL_FOLDERS;
          select.addEventListener("change", () => {
            inFolder = select.value === ALL_FOLDERS ? null : select.value;
            render();
          });
        },
      });
    }
    render();
    footer.addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()))
      .addButton((button) => button.setButtonText(this.words.button ?? t("notes_import_button")).setCta().onClick(() => {
        if (!selected.size) return new Notice(this.words.choose);
        if (!this.words.noFolder && !validFolder(this.folder)) return new Notice(t("notes_bad_folder"));
        this.finish({ ids: [...selected], folder: this.folder });
        this.close();
      }));
  }

  override onClose(): void {
    this.contentEl.empty();
    this.finish(null);
  }
}

class SyncModal extends Modal {
  constructor(
    app: App,
    private notebook: string,
    private changes: NoteChange[],
    private finish: (choice: SyncChoice[]) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(t("notes_sync"));
    const el = this.contentEl;
    el.createEl("p", { text: t("notes_sync_desc", { notebook: this.notebook }) });
    const list = el.createDiv({ cls: "extendlm-note-list" });
    const selected = new Map<NoteChange, SyncDirection>();
    for (const change of this.changes) {
      const row = new Setting(list).setName(change.path).setDesc(t(`notes_state_${change.state}`));
      if (change.state === "missing") continue;
      if (change.versions) {
        const comparison = list.createEl("details", { cls: "extendlm-compare" });
        comparison.createEl("summary", { text: t("notes_compare") });
        comparison.createEl("strong", { text: t("notes_vault_version", { name: change.path }) });
        comparison.createEl("pre", { text: change.versions.local });
        comparison.createEl("strong", { text: t("notes_online_version", { name: change.title }) });
        comparison.createEl("pre", { text: change.versions.remote });
      }
      const initial = change.state === "conflict" ? "skip" : change.state;
      if (initial !== "skip") selected.set(change, initial);
      row.addDropdown((dropdown) => {
        dropdown.addOption("skip", t("notes_skip"));
        if (change.state !== "pull") dropdown.addOption("push", t("notes_push"));
        if (change.state !== "push") dropdown.addOption("pull", t("notes_pull"));
        dropdown.setValue(initial).onChange((value) => {
          if (value === "push" || value === "pull") selected.set(change, value);
          else selected.delete(change);
        });
      });
    }
    new Setting(el)
      .addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()))
      .addButton((button) => button.setButtonText(t("notes_apply")).setCta().onClick(() => {
        this.finish([...selected].map(([change, direction]) => ({ change, direction })));
        this.close();
      }));
  }

  override onClose(): void {
    this.contentEl.empty();
    this.finish([]);
  }
}

export const chooseImports = (app: App, notebook: string, notes: ImportItem[], folder: string, words?: ImportWords): Promise<ImportChoice | null> =>
  new Promise((resolve) => new ImportModal(app, notebook, notes, folder, resolve, words).open());

export const chooseSync = (app: App, notebook: string, changes: NoteChange[]): Promise<SyncChoice[]> =>
  new Promise((resolve) => new SyncModal(app, notebook, changes, resolve).open());
