import { Modal, Notice, Setting, type App } from "obsidian";

import { t } from "../i18n";
import type { NoteChange, SyncDirection } from "../linkedNotes";
import type { NotebookNote } from "../mcp/api";
import { validFolder } from "../obsidian/noteFiles";
import { FolderSuggest } from "./fileSuggest";

interface ImportChoice {
  ids: string[];
  folder: string;
}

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
}

class ImportModal extends Modal {
  constructor(
    app: App,
    private notebook: string,
    private notes: Pick<NotebookNote, "id" | "title">[],
    private folder: string,
    private finish: (choice: ImportChoice | null) => void,
    private words: ImportWords = { title: t("notes_import"), desc: t("notes_import_desc", { notebook }), choose: t("notes_choose"), selected: (count) => t("notes_selected", { count }) },
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle(this.words.title);
    const el = this.contentEl;
    el.createEl("p", { text: this.words.desc });
    new Setting(el).setName(t("generate_folder")).setDesc(t("folder_hint")).addText((input) => {
      input.setPlaceholder(t("folder_top")).setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
      new FolderSuggest(this.app, input.inputEl);
    });
    const selected = new Set<string>();
    const filter = el.createEl("input", { type: "search", cls: "extendlm-prompt-input", placeholder: t("notes_filter") });
    const controls = new Setting(el);
    const list = el.createDiv({ cls: "extendlm-note-list" });
    const footer = new Setting(el);
    const update = (): void => { footer.setName(this.words.selected(selected.size)); };
    const visible = () => this.notes.filter((note) => note.title.toLowerCase().includes(filter.value.trim().toLowerCase()));
    const render = (): void => {
      list.empty();
      for (const note of visible()) {
        const row = list.createEl("label", { cls: "extendlm-import-row" });
        const box = row.createEl("input", { type: "checkbox" });
        box.checked = selected.has(note.id);
        box.addEventListener("change", () => {
          if (box.checked) selected.add(note.id);
          else selected.delete(note.id);
          update();
        });
        row.createSpan({ text: note.title || t("notebook_untitled") });
      }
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
    render();
    footer.addButton((button) => button.setButtonText(t("common_cancel")).onClick(() => this.close()))
      .addButton((button) => button.setButtonText(t("notes_import_button")).setCta().onClick(() => {
        if (!selected.size) return new Notice(this.words.choose);
        if (!validFolder(this.folder)) return new Notice(t("notes_bad_folder"));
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

export const chooseImports = (app: App, notebook: string, notes: Pick<NotebookNote, "id" | "title">[], folder: string, words?: ImportWords): Promise<ImportChoice | null> =>
  new Promise((resolve) => new ImportModal(app, notebook, notes, folder, resolve, words).open());

export const chooseSync = (app: App, notebook: string, changes: NoteChange[]): Promise<SyncChoice[]> =>
  new Promise((resolve) => new SyncModal(app, notebook, changes, resolve).open());
