import { Modal, type App } from "obsidian";
import type { Report } from "../sync/engine";

export function formatReport(report: Report): string {
  return [
    `Created ${report.created}`, `Updated ${report.updated}`, `Unchanged ${report.unchanged}`,
    `Skipped ${report.skipped}`, `Source deleted ${report.deleted}`, `Conflicts ${report.conflicts}`, `Errors ${report.errors}`
  ].join(" · ");
}

export class DetailModal extends Modal {
  constructor(app: App, private readonly heading: string, private readonly summary: string, private readonly lines: string[]) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(this.heading);
    this.contentEl.createEl("p", { text: this.summary });
    if (this.lines.length) {
      const list = this.contentEl.createEl("ul", { cls: "zotero-atomic-details" });
      for (const line of this.lines) list.createEl("li", { text: line });
    }
  }

  onClose(): void { this.contentEl.empty(); }
}
