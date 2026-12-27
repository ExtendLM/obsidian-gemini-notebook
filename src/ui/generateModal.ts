import { Modal, Notice, Setting, type App } from "obsidian";

import { t, tCount, type MessageKey } from "../i18n";
import type ExtendLMPlugin from "../main";
import { STUDIO_KINDS, type StudioKindInfo } from "../studioKinds";
import { FolderSuggest } from "./fileSuggest";

const defaults = (info: StudioKindInfo): Record<string, string> => Object.fromEntries(info.options.map((option) => [option.key, option.values[0] ?? ""]));

/** Chooses what Studio item to make, with the options its kind requires, and where the file goes. */
export class GenerateModal extends Modal {
  private info: StudioKindInfo = STUDIO_KINDS[0];
  private options: Record<string, string> = defaults(this.info);
  private prompt = "";
  private language: string;
  private folder: string;

  constructor(
    app: App,
    private readonly plugin: ExtendLMPlugin,
    private readonly sourceCount: number,
    kind?: string,
  ) {
    super(app);
    this.info = STUDIO_KINDS.find((info) => info.kind === kind) ?? this.info;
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

  private render(): void {
    const el = this.contentEl;
    el.empty();
    el.createEl("p", { cls: "extendlm-muted", text: this.sourceCount > 0 ? tCount("generate_sources", this.sourceCount) : t("generate_no_sources") });

    new Setting(el).setName(t("generate_kind")).addDropdown((dropdown) => {
      for (const info of STUDIO_KINDS) dropdown.addOption(info.kind, t(("studio_kind_" + info.kind) as MessageKey));
      dropdown.setValue(this.info.kind).onChange((kind) => {
        this.info = STUDIO_KINDS.find((info) => info.kind === kind) ?? this.info;
        this.options = defaults(this.info);
        this.render();
      });
    });
    for (const option of this.info.options) {
      new Setting(el).setName(t(("studio_option_" + option.key) as MessageKey)).addDropdown((dropdown) => {
        for (const value of option.values) dropdown.addOption(value, t(("studio_value_" + value) as MessageKey));
        dropdown.setValue(this.options[option.key] ?? "").onChange((value) => (this.options[option.key] = value));
      });
    }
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
      .addText((text) => text.setValue(this.language).onChange((value) => (this.language = value.trim())));
    new Setting(el)
      .setName(t("generate_folder"))
      .setDesc(t("generate_folder_desc"))
      .addText((text) => {
        text.setValue(this.folder).onChange((value) => (this.folder = value.trim().replace(/^\/+|\/+$/g, "")));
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
