import { Modal, Notice, Setting, type App } from "obsidian";

import { hasMessage, localeCode, t, tCount, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import { configLabel, readableId } from "../studioConfig";
import { missingText, optionDefault, optionValues, pickedValues, shownOptions, type StudioKindInfo, type StudioOption } from "../studioKinds";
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
  private folder: string;
  /** The rows of the kind's options; they follow the format and the language that are chosen. */
  private optionsEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
    private sourceCount: number,
    kind?: string,
  ) {
    super(app);
    this.kinds = plugin.studioKinds();
    this.info = this.kinds.find((info) => info.kind === kind) ?? this.kinds[0];
    this.options = defaults(this.info);
    this.language = plugin.outputLanguage();
    this.folder = plugin.studioFolder();
  }

  override onOpen(): void {
    this.setTitle(t("generate_title"));
    this.render();
  }

  override onClose(): void {
    this.contentEl.empty();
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

  /** The option rows that apply to what is chosen, each with the values on offer right now. */
  private renderOptions(): void {
    const el = this.optionsEl;
    if (!el) return;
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

  private render(): void {
    const el = this.contentEl;
    el.empty();
    const sources = el.createEl("p", { cls: "extendlm-muted extendlm-generate-sources" });
    sources.createSpan({ text: this.sourceCount > 0 ? tCount("generate_sources", this.sourceCount) : t("generate_no_sources") });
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
    this.renderOptions();
    new Setting(el)
      .setName(t("generate_prompt"))
      .setDesc(t("generate_prompt_desc"))
      .setClass("extendlm-wide-setting")
      .addTextArea((area) => {
        area.setValue(this.prompt).onChange((value) => (this.prompt = value));
        area.inputEl.rows = 3;
        area.inputEl.addClass("extendlm-generate-prompt");
      });
    new Setting(el)
      .setName(t("generate_language"))
      .setDesc(t("generate_language_desc"))
      .addText((text) =>
        text.setValue(this.language).onChange((value) => {
          this.language = value.trim();
          // Some choices depend on the language; only the option rows are drawn again, the field keeps its focus.
          this.renderOptions();
        }),
      );
    new Setting(el)
      .setName(t("generate_folder"))
      .setDesc(t("generate_folder_desc") + " " + t("folder_hint"))
      .addText((text) => {
        text.setPlaceholder(t("folder_top")).setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
        new FolderSuggest(this.app, text.inputEl);
      });
    new Setting(el).addButton((button) =>
      button
        .setButtonText(t("generate_button"))
        .setCta()
        .setDisabled(this.sourceCount === 0)
        .onClick(async () => {
          if (this.info.promptRequired && !this.prompt.trim()) {
            new Notice(t("generate_prompt_required"));
            return;
          }
          if (!this.plugin.isLanguageCode(this.language)) {
            new Notice(t("generate_language_invalid"));
            return;
          }
          if (missingText(this.info, this.options)) {
            new Notice(t("generate_custom_style_required"));
            return;
          }
          button.setDisabled(true).setButtonText(t("generate_starting"));
          try {
            await this.plugin.generate({ info: this.info, options: { ...this.options }, prompt: this.prompt, language: this.language, folder: this.folder });
            this.close();
          } catch (error) {
            this.plugin.report(error);
            button.setDisabled(false).setButtonText(t("generate_button"));
          }
        }),
    );
  }
}
