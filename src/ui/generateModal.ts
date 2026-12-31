import { Modal, Notice, Setting, TextComponent, type App, type ButtonComponent } from "obsidian";

import { hasMessage, localeCode, t, tCount, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import { validFolder } from "../obsidian/noteFiles";
import type { PluginSettings, StudioSavePreference } from "../settings";
import { configLabel, readableId } from "../studioConfig";
import { matchLanguage, missingText, optionDefault, optionValues, pickedValues, shownOptions, type StudioKindInfo, type StudioLanguage, type StudioOption } from "../studioKinds";
import { FolderSuggest } from "./fileSuggest";

const defaults = (info: StudioKindInfo): Record<string, string> => Object.fromEntries(info.options.map((option) => [option.key, optionDefault(option)]));

/** Chooses what Studio item to make, with the options its kind requires, and where the file goes. */
export class GenerateModal extends Modal {
  /** The kinds with the options on offer when the dialog opened. */
  private readonly kinds: readonly StudioKindInfo[];
  private info: StudioKindInfo;
  private options: Record<string, string>;
  private prompt = "";
  private language: string;
  private readonly folderEdits: PluginSettings["studioSaveByKind"] = {};
  /** The rows of the kind's options; they follow the format and the language that are chosen. */
  private optionsEl: HTMLElement | null = null;
  /** The language row; its list follows the kind and the format. */
  private languageEl: HTMLElement | null = null;
  /** How many sources the item would use: as the list of sources read last has it, null when none was read. */
  private sourceCount: number | null;
  /** The list of sources is being read again. */
  private checking = false;
  private starting = false;
  private sourcesEl: HTMLElement | null = null;
  private sourcesTextEl: HTMLElement | null = null;
  private generateButton: ButtonComponent | null = null;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
    kind?: string,
  ) {
    super(app);
    this.sourceCount = plugin.knownSourceCount();
    this.kinds = plugin.studioKinds();
    this.info = this.kinds.find((info) => info.kind === kind) ?? this.kinds[0];
    this.options = defaults(this.info);
    this.language = plugin.outputLanguage();
  }

  override onOpen(): void {
    this.setTitle(t("generate_title"));
    this.modalEl.addClass("extendlm-generate-modal");
    this.render();
    // The dialog does not wait for the list of sources: the line that counts them follows when it is read.
    void this.countSources();
  }

  /** Reads the list of sources again and says how many the item would use. */
  private async countSources(): Promise<void> {
    this.checking = true;
    this.showSourceCount();
    try {
      this.sourceCount = await this.plugin.enabledSourceCount(true);
    } catch (error) {
      this.plugin.report(error);
      // Without any list of sources there is nothing to make an item from.
      if (this.sourceCount === null) this.close();
    } finally {
      this.checking = false;
      this.showSourceCount();
    }
  }

  /** The line that counts the sources, and the button, which needs at least one. */
  private showSourceCount(): void {
    const line = this.sourcesEl;
    const text = this.sourcesTextEl;
    if (!line || !text || !line.isConnected) return;
    line.toggleClass("is-checking", this.checking);
    text.empty();
    if (this.sourceCount === null) {
      text.createSpan({ cls: "extendlm-spinner extendlm-button-spinner", attr: { "aria-hidden": "true" } });
      text.createSpan({ text: t("generate_sources_checking") });
    } else {
      text.setText(this.sourceCount > 0 ? tCount("generate_sources", this.sourceCount) : t("generate_no_sources"));
    }
    this.generateButton?.setDisabled(this.starting || this.sourceCount === 0);
  }

  override onClose(): void {
    this.contentEl.empty();
    // Keep edits across kind changes and dismissals without writing settings on every keystroke.
    if (Object.keys(this.folderEdits).length) {
      Object.assign(this.plugin.settings.studioSaveByKind, this.folderEdits);
      void this.plugin.saveSettings().catch((error: unknown) => this.plugin.report(error));
    }
  }

  /**
   * A text of the plugin; for an option or a value that is newer than this version, the text its config
   * brings, and without one the name itself made readable.
   */
  private text(key: string, name: string): string {
    return hasMessage(key) ? t(key) : (configLabel(this.plugin.studioConfig(), localeCode(), key) ?? readableId(name));
  }

  private description(key: string): string | undefined {
    return hasMessage(key) ? t(key) : configLabel(this.plugin.studioConfig(), localeCode(), key);
  }

  private valueLabel(option: StudioOption, value: string): string {
    if (option.numeric) return option.key.endsWith("_minutes") ? tCount("studio_minutes", Number(value)) : value;
    return this.text("studio_value_" + value, value);
  }

  /**
   * The languages this kind takes with what is chosen. A language it does not take gives way to the usual
   * one, and that to English.
   */
  private languages(): StudioLanguage[] {
    const languages = this.plugin.studioLanguages(this.info.kind, this.options);
    if (languages.length > 0 && !languages.some((language) => language.code === this.language)) {
      this.language = matchLanguage(languages, this.language) ?? matchLanguage(languages, this.plugin.outputLanguage()) ?? matchLanguage(languages, "en") ?? languages[0].code;
    }
    return languages;
  }

  private renderLanguage(): void {
    const el = this.languageEl;
    if (!el) return;
    el.empty();
    const languages = this.languages();
    new Setting(el)
      .setName(t("generate_language"))
      .setDesc(t("generate_language_desc"))
      .addDropdown((dropdown) => {
        // Without a list, or with a language the list lacks, the code itself is the choice.
        if (!languages.some((language) => language.code === this.language)) dropdown.addOption(this.language, this.language);
        for (const language of languages) dropdown.addOption(language.code, language.name);
        dropdown.setValue(this.language).onChange((value) => {
          this.language = value;
          // Some choices depend on the language: the option rows are drawn again.
          this.renderOptionRows();
        });
      });
  }

  /** The language and the option rows: each depends on the other (a format has its languages, a language its lengths). */
  private renderOptions(): void {
    this.renderLanguage();
    this.renderOptionRows();
  }

  /** The option rows that apply to what is chosen, each with the values on offer right now. */
  private renderOptionRows(): void {
    const el = this.optionsEl;
    if (!el) return;
    // The language is settled first: an option's values can depend on it.
    this.languages();
    el.empty();
    for (const option of shownOptions(this.info, this.options)) {
      const row = new Setting(el).setName(this.text(option.label ?? "studio_option_" + option.key, option.key));
      const description = option.desc ? this.description(option.desc) : undefined;
      if (description) row.setDesc(description);
      if (option.type === "toggle") {
        row.addToggle((toggle) => toggle.setValue(this.options[option.key] === "true").onChange((value) => (this.options[option.key] = String(value))));
      } else if (option.type === "several") {
        // Any of them, and never none: the last one that is ticked stays ticked.
        const boxes = row.controlEl.createDiv({ cls: "extendlm-option-several" });
        for (const value of option.values) {
          const label = boxes.createEl("label");
          const box = label.createEl("input", { type: "checkbox" });
          box.checked = pickedValues(option, this.options).includes(value);
          label.createSpan({ text: this.valueLabel(option, value) });
          box.addEventListener("change", () => {
            const picked = new Set(pickedValues(option, this.options));
            if (box.checked) picked.add(value);
            else if (picked.size > 1) picked.delete(value);
            else box.checked = true;
            this.options[option.key] = option.values.filter((candidate) => picked.has(candidate)).join(",");
          });
        }
      } else if (option.type === "text") {
        row.setClass("extendlm-wide-setting").addText((text) => {
          text.setValue(this.options[option.key] ?? "").onChange((value) => (this.options[option.key] = value));
          if (option.maxLength) text.inputEl.maxLength = option.maxLength;
        });
      } else {
        const offered = optionValues(option, this.options, this.language);
        // A choice that is no longer on offer (another format, another language) falls back to the default.
        if (!offered.includes(this.options[option.key] ?? "")) this.options[option.key] = offered[0] ?? "";
        row.addDropdown((dropdown) => {
          for (const value of offered) dropdown.addOption(value, this.valueLabel(option, value));
          dropdown.setValue(this.options[option.key] ?? "").onChange((value) => {
            this.options[option.key] = value;
            this.renderOptions();
          });
        });
      }
    }
  }

  private renderFolder(el: HTMLElement): StudioSavePreference {
    const kind = this.info.kind;
    const previous = this.folderEdits[kind] ?? this.plugin.settings.studioSaveByKind[kind];
    const save = previous ? { ...previous } : { enabled: true, folder: this.plugin.studioFolder() };
    const row = new Setting(el).setName(t("generate_folder")).setClass("extendlm-generate-save");
    const field = new TextComponent(row.controlEl);
    field.inputEl.setAttribute("aria-label", t("settings_studio_folder_name"));
    field.setPlaceholder(t("folder_top")).setValue(save.folder).onChange((value) => {
      save.folder = value.trim().replace(/^\/+|\/+$/g, "");
      this.folderEdits[kind] = save;
    });
    new FolderSuggest(this.app, field.inputEl);
    const show = (): void => {
      field.setDisabled(!save.enabled);
      const auto = this.plugin.studioDownloadFolder();
      const hint = save.enabled ? t("generate_folder_desc") + " " + t("folder_hint") : "";
      const autoHint = auto === null ? "" : t("studio_auto_current", { folder: auto || t("studio_vault_root") });
      row.setDesc([hint, autoHint].filter(Boolean).join(" ") || t("generate_folder_off"));
    };
    row.addToggle((toggle) =>
      toggle.setTooltip(t("generate_folder")).setValue(save.enabled).onChange((enabled) => {
        save.enabled = enabled;
        this.folderEdits[kind] = save;
        show();
      }),
    );
    show();
    return save;
  }

  private render(): void {
    this.contentEl.empty();
    const el = this.contentEl.createDiv({ cls: "extendlm-generate-body" });
    const sources = el.createEl("p", { cls: "extendlm-muted extendlm-generate-sources" });
    this.sourcesEl = sources;
    this.sourcesTextEl = sources.createSpan();
    const choose = sources.createEl("button", { cls: "extendlm-sources-link", text: t("generate_choose_sources"), attr: { title: t("sources_select_tip") } });
    choose.addEventListener("click", () => {
      void this.plugin
        .chooseSources()
        .then(async (changed) => {
          if (!changed) return;
          this.sourceCount = await this.plugin.enabledSourceCount();
          // What was filled in is kept: the dialog is drawn again from it.
          this.render();
        })
        .catch((error: unknown) => this.plugin.report(error));
    });

    new Setting(el).setName(t("generate_kind")).addDropdown((dropdown) => {
      for (const info of this.kinds) dropdown.addOption(info.kind, t(("studio_kind_" + info.kind) as MessageKey));
      dropdown.setValue(this.info.kind).onChange((kind) => {
        this.info = this.kinds.find((info) => info.kind === kind) ?? this.info;
        this.options = defaults(this.info);
        this.render();
      });
    });
    this.optionsEl = el.createDiv();
    new Setting(el)
      .setName(t("generate_prompt"))
      .setDesc(t("generate_prompt_desc"))
      .setClass("extendlm-wide-setting")
      .addTextArea((area) => {
        area.setValue(this.prompt).onChange((value) => (this.prompt = value));
        area.inputEl.rows = 3;
        area.inputEl.addClass("extendlm-generate-prompt");
      });
    this.languageEl = el.createDiv();
    this.renderOptions();
    const save = this.renderFolder(el);
    new Setting(this.contentEl).setClass("extendlm-generate-footer").addButton((button) => {
      this.generateButton = button;
      button
        .setButtonText(t("generate_button"))
        .setCta()
        .onClick(async () => {
          if (this.info.promptRequired && !this.prompt.trim()) {
            new Notice(t("generate_prompt_required"));
            return;
          }
          if (missingText(this.info, this.options)) {
            new Notice(t("generate_custom_style_required"));
            return;
          }
          if (save.enabled && !validFolder(save.folder)) {
            new Notice(t("notes_bad_folder"));
            return;
          }
          this.starting = true;
          button.setDisabled(true).setButtonText(t("generate_starting"));
          try {
            await this.plugin.generate({ info: this.info, options: { ...this.options }, prompt: this.prompt, language: this.language, folder: save.enabled ? save.folder : null });
            this.close();
          } catch (error) {
            this.plugin.report(error);
            this.starting = false;
            button.setButtonText(t("generate_button"));
            this.showSourceCount();
          }
        });
    });
    this.showSourceCount();
  }
}
