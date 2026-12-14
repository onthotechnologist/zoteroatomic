import { PluginSettingTab, Setting, type App } from "obsidian";
import type ZoteroAtomic from "./main";
import { renderAtomic, renderSource } from "./notes/atomic-note";
import {
  ANNOTATION_TYPES, DEFAULT_ATOMIC_TEMPLATE, DEFAULT_SOURCE_TEMPLATE, folderPath,
  type Naming, type Settings
} from "./settings";
import { filterSettings } from "./ui/filters";
import { DetailModal } from "./ui/report";
import type { AnnotationRecord } from "./zotero/types";

const NAMING: Record<Naming, string> = {
  "comment-first": "Comment, then highlight", highlight: "First words of highlight",
  comment: "First words of comment", citation: "Author, year and page", id: "Annotation ID", custom: "Custom template"
};

const EXAMPLE: AnnotationRecord = {
  source: {
    library: "users/0", key: "SAMPLE01", type: "journalArticle", title: "Illustrative publication",
    authors: ["Ada Example"], date: "2025-03-14", year: 2025, publication: "Example Journal", publisher: "",
    volume: "5", issue: "2", doi: "", isbn: "", citekey: "", fields: { pages: "12–20" }
  },
  attachment: { key: "SAMPLE02", title: "Article PDF", filename: "article.pdf" },
  annotation: {
    key: "SAMPLE03", type: "highlight", text: "An illustrative quotation.", comment: "A sample research question.",
    color: "#a28ae5", tags: ["atomic"], page: "14", pageIndex: 2, created: "", modified: "", sortIndex: ""
  }
};

export class ZoteroAtomicSettingsTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: ZoteroAtomic) { super(app, plugin); }

  display(): void {
    const { containerEl, plugin } = this;
    const settings = plugin.settings;
    containerEl.empty();
    new Setting(containerEl).setName("Connection").setHeading();
    new Setting(containerEl).setName("Zotero Local API")
      .setDesc("Start Zotero and enable “Allow other applications on this computer to communicate with Zotero” in Zotero → Settings → Advanced.");
    const connection = new Setting(containerEl).setName("Connection status").setDesc("http://localhost:23119/api/");
    connection.addButton(button => button.setButtonText("Test connection").onClick(async () => {
      button.setDisabled(true);
      try {
        connection.setDesc(await plugin.testConnection(false));
      } finally { button.setDisabled(false); }
    }));

    new Setting(containerEl).setName("Import").setHeading();
    this.folder("Atomic notes folder", "Use / for the vault root.", "atomicFolder");
    this.toggle("Create source notes", "Create one bibliographic note per publication and link annotations to it.", "sourceNotes");
    this.folder("Source notes folder", "Used when source notes are enabled.", "sourceFolder");
    new Setting(containerEl).setName("File naming").addDropdown(dropdown => {
      for (const [value, label] of Object.entries(NAMING)) dropdown.addOption(value, label);
      dropdown.setValue(settings.naming).onChange(value => {
        if (Object.prototype.hasOwnProperty.call(NAMING, value)) settings.naming = value as Naming;
        plugin.saveSettings();
      });
    });
    this.text("Custom file name", "Example {{source.author}} {{source.year}} p {{annotation.page}}", "customName");
    for (const type of ANNOTATION_TYPES) {
      new Setting(containerEl).setName("Import " + type + " annotations").addToggle(toggle => toggle
        .setValue(settings.annotationTypes.includes(type)).onChange(value => {
          settings.annotationTypes = value ? [...settings.annotationTypes, type] : settings.annotationTypes.filter(entry => entry !== type);
          plugin.saveSettings();
        }));
    }
    new Setting(containerEl).setName("Default filters").setHeading();
    filterSettings(containerEl, settings.filters, () => plugin.saveSettings());

    new Setting(containerEl).setName("Synchronization").setHeading();
    this.toggle("Sync at startup", "Refresh notes and check connected publications when the vault opens.", "startup");
    this.toggle("Background synchronization", "Also refresh notes from publications outside the connected list on the same interval.", "background", true);
    new Setting(containerEl).setName("Interval in minutes").setDesc("From 1 to 1440 minutes.")
      .addText(text => text.setValue(String(settings.interval)).onChange(value => {
        const minutes = Number(value);
        const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440;
        text.inputEl.setAttribute("aria-invalid", String(!valid));
        if (valid) { settings.interval = minutes; plugin.saveSettings(true); }
      }));
    this.toggle("Automatic sync notifications", "Show result counts after startup and background runs.", "notices");

    new Setting(containerEl).setName("Connected Zotero sources").setHeading();
    new Setting(containerEl).setName("Automatic import")
      .setDesc("New annotations from every PDF in these publications follow the default import filters.")
      .addButton(button => button.setButtonText("Connect sources").onClick(() => plugin.connectSourcesPicker()))
      .addButton(button => button.setButtonText("Sync now").setDisabled(!settings.connectedSources.length)
        .onClick(() => plugin.syncConnected()));
    for (const source of settings.connectedSources) {
      new Setting(containerEl).setName(source.title || source.key).setDesc(source.library)
        .addButton(button => button.setButtonText("Disconnect").onClick(() => {
          plugin.disconnectSource(source.library, source.key);
          this.display();
        }));
    }

    new Setting(containerEl).setName("Templates").setHeading();
    this.folder("Templates folder", "Folder for optional Markdown template files.", "templateFolder");
    this.text("Atomic template file", "Optional filename in the templates folder, with .md extension.", "atomicTemplateFile");
    this.template("Atomic note template", "Place {{annotation.managed_block}} on its own line. The plugin adds Properties.", "atomicTemplate");
    this.text("Source template file", "Optional filename in the templates folder, with .md extension.", "sourceTemplateFile");
    this.template("Source note template", "Markdown body for new source notes.", "sourceTemplate");
    new Setting(containerEl).setName("Template variables").addButton(button => button.setButtonText("View variables").onClick(() => {
      new DetailModal(this.app, "Template variables", "Use {{namespace.variable}}. Markdown body values are escaped as plain text.", [
        "source.title, authors, author, year, date, type, publication, publisher, volume, issue, doi, isbn, citekey, key, url",
        "source.fields.<Zotero field> · example {{source.fields.pages}}",
        "annotation.key, type, text, comment, color, tags, page, created, modified, url, managed_block",
        "attachment.key, title, filename",
        "library.id · note.title · sync.imported_at, last_synced_at, source_deleted"
      ]).open();
    }));
    new Setting(containerEl).setName("Template preview")
      .addButton(button => button.setButtonText("Atomic note").onClick(() => { void this.preview(false); }))
      .addButton(button => button.setButtonText("Source note").onClick(() => { void this.preview(true); }));
    new Setting(containerEl).setName("Restore default templates").addButton(button => button.setButtonText("Restore defaults").onClick(() => {
      settings.atomicTemplate = DEFAULT_ATOMIC_TEMPLATE;
      settings.sourceTemplate = DEFAULT_SOURCE_TEMPLATE;
      settings.atomicTemplateFile = "";
      settings.sourceTemplateFile = "";
      plugin.saveSettings();
      this.display();
    }));

    new Setting(containerEl).setName("Advanced").setHeading();
    this.toggle("Diagnostic logging", "Log aggregate sync counts locally in the developer console.", "debug");
    new Setting(containerEl).setName("Export diagnostic report").setDesc("Save the latest result counts to a JSON file in the vault.")
      .addButton(button => button.setButtonText("Export").onClick(() => { void plugin.exportDiagnostics(); }));
    new Setting(containerEl).setName("Check note integrity").setDesc("Look for duplicate identities and damaged managed blocks.")
      .addButton(button => button.setButtonText("Check").onClick(() => { void plugin.inspectIntegrity(); }));
  }

  private toggle(name: string, description: string, key: "sourceNotes" | "startup" | "background" | "notices" | "debug",
    timerChanged = false): void {
    new Setting(this.containerEl).setName(name).setDesc(description).addToggle(toggle => toggle
      .setValue(this.plugin.settings[key]).onChange(value => {
        this.plugin.settings[key] = value;
        this.plugin.saveSettings(timerChanged);
      }));
  }

  private folder(name: string, description: string, key: "atomicFolder" | "sourceFolder" | "templateFolder"): void {
    const setting = new Setting(this.containerEl).setName(name).setDesc(description);
    setting.addText(text => text.setValue(this.plugin.settings[key] || "/").onChange(value => {
      try {
        this.plugin.settings[key] = folderPath(value);
        text.inputEl.setAttribute("aria-invalid", "false");
        setting.setDesc(description);
        this.plugin.saveSettings();
      } catch {
        text.inputEl.setAttribute("aria-invalid", "true");
        setting.setDesc("Enter a vault-relative folder path.");
      }
    }));
  }

  private text(name: string, description: string, key: "customName" | "atomicTemplateFile" | "sourceTemplateFile"): void {
    new Setting(this.containerEl).setName(name).setDesc(description).addText(text => text
      .setValue(this.plugin.settings[key]).onChange(value => {
        this.plugin.settings[key] = value;
        this.plugin.saveSettings();
      }));
  }

  private template(name: string, description: string, key: "atomicTemplate" | "sourceTemplate"): void {
    new Setting(this.containerEl).setName(name).setDesc(description).addTextArea(text => {
      text.inputEl.rows = 7;
      text.inputEl.addClass("zotero-atomic-template-input");
      text.setValue(this.plugin.settings[key]).onChange(value => {
        this.plugin.settings[key] = value;
        this.plugin.saveSettings();
      });
    });
  }

  private async preview(source: boolean): Promise<void> {
    const settings: Settings = { ...this.plugin.settings, sourceNotes: source };
    if (source) settings.atomicTemplateFile = "";
    try {
      const templates = await this.plugin.createStore().templates(settings);
      const date = new Date().toISOString();
      const rendered = source ? renderSource(EXAMPLE.source, templates.source, date) : renderAtomic(EXAMPLE, templates.atomic, date);
      const modal = new DetailModal(this.app, "Template preview", "Sample Markdown with Properties", []);
      modal.open();
      modal.contentEl.createEl("pre", { cls: "zotero-atomic-template-preview", text: rendered });
    } catch (error) {
      new DetailModal(this.app, "Template needs attention", error instanceof Error ? error.message : "Could not render the template.", []).open();
    }
  }
}
