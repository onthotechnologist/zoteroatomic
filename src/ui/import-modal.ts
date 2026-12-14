import { ButtonComponent, Modal, Setting, type App } from "obsidian";
import { recordId } from "../notes/names";
import { type Filters, type Settings } from "../settings";
import type { Selection } from "../sync/engine";
import { matches, supported } from "../sync/filters";
import type { ZoteroClient } from "../zotero/client";
import { sourceKey, type AnnotationRecord, type Collection, type LibraryId, type ZoteroSource } from "../zotero/types";
import { filterSettings } from "./filters";

interface ImportActions {
  client(signal: AbortSignal): ZoteroClient;
  existing(signal: AbortSignal): Promise<Map<string, number>>;
  commit(selections: Selection[]): Promise<void>;
  connect(sources: ZoteroSource[], initial: Selection[]): Promise<void>;
}

interface PreviewGroup {
  title: string;
  pdfs: { title: string; key: string; rows: AnnotationRecord[] }[];
}

export class ImportModal extends Modal {
  private readonly chosen = new Map<string, ZoteroSource>();
  private readonly files = new Set<string>();
  private readonly excluded = new Set<string>();
  private readonly explicitlySelected = new Set<string>();
  private readonly filters: Filters;
  private readonly lifetime = new AbortController();
  private searchRequest?: AbortController;
  private collectionRequest?: AbortController;
  private searchTimer?: number;
  private existing = new Map<string, number>();
  private library: LibraryId = "users/0";
  private collection = "";
  private search = "";
  private browseStatus?: HTMLElement;
  private browseRows?: HTMLElement;
  private selectedCount?: HTMLElement;
  private previewButton?: ButtonComponent;
  private collectionSelect?: HTMLSelectElement;
  private previews: PreviewGroup[] = [];
  private previewErrors: string[] = [];
  private connectionPreviewIncomplete = false;
  private busy = false;

  constructor(app: App, private readonly settings: Settings, private readonly actions: ImportActions,
    private readonly fromCollection: boolean, private readonly connectMode = false) {
    super(app);
    this.filters = structuredClone(settings.filters);
  }

  onOpen(): void {
    this.setTitle(this.connectMode ? "Connect Zotero sources" : this.fromCollection ? "Import from collection" : "Import annotations");
    this.modalEl.addClass("zotero-atomic-modal");
    void this.openBrowser();
  }

  onClose(): void {
    this.lifetime.abort();
    this.cancelSearch();
    this.collectionRequest?.abort();
    this.contentEl.empty();
  }

  private cancelSearch(): void {
    this.searchRequest?.abort();
    if (this.searchTimer !== undefined) window.clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
  }

  private async openBrowser(): Promise<void> {
    this.contentEl.empty();
    this.status(this.contentEl, "Connecting to Zotero…");
    try {
      const client = this.actions.client(this.lifetime.signal);
      await client.testConnection();
      const [libraries, existing] = await Promise.all([client.libraries(), this.connectMode ? Promise.resolve(new Map<string, number>()) : this.actions.existing(this.lifetime.signal)]);
      if (this.lifetime.signal.aborted) return;
      this.existing = existing;
      if (!libraries.some(library => library.id === this.library)) this.library = libraries[0]?.id ?? "users/0";
      this.contentEl.empty();
      if (this.connectMode) {
        this.status(this.contentEl, `Preview existing annotations from all PDFs before connecting. Future checks run every ${this.settings.interval} min and use the default import filters.`);
      }
      new Setting(this.contentEl).setName("Library").addDropdown(dropdown => {
        for (const library of libraries) dropdown.addOption(library.id, library.name);
        dropdown.setValue(this.library).onChange(value => {
          const library = libraries.find(candidate => candidate.id === value);
          if (!library) return;
          this.library = library.id;
          this.collection = "";
          void this.loadCollections();
        });
      });
      new Setting(this.contentEl).setName("Collection").addDropdown(dropdown => {
        this.collectionSelect = dropdown.selectEl;
        dropdown.onChange(value => {
          this.collection = value;
          this.scheduleSearch(0);
        });
      });
      new Setting(this.contentEl).setName("Search publications").addSearch(search => search
        .setPlaceholder("Title, author or year").setValue(this.search).onChange(value => {
          this.search = value;
          this.scheduleSearch(300);
        }));
      this.browseStatus = this.status(this.contentEl, "");
      this.browseRows = this.contentEl.createDiv({ cls: "zotero-atomic-list" });
      const footer = this.contentEl.createDiv({ cls: "zotero-atomic-footer" });
      this.selectedCount = footer.createSpan();
      new ButtonComponent(footer).setButtonText("Clear selection").onClick(() => {
        this.chosen.clear();
        this.updateChosen();
        this.browseRows?.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach(input => { input.checked = false; });
      });
      this.previewButton = new ButtonComponent(footer).setButtonText(this.connectMode ? "Preview connection" : "Preview annotations").setCta().onClick(() => {
        if (!this.busy && this.chosen.size) void this.loadPreview().catch(error => {
          if (!this.lifetime.signal.aborted) this.status(this.contentEl, this.message(error));
        });
      });
      this.updateChosen();
      await this.loadCollections();
    } catch (error) {
      if (!this.lifetime.signal.aborted) {
        this.contentEl.empty();
        this.status(this.contentEl, this.message(error));
        new ButtonComponent(this.contentEl).setButtonText("Retry").onClick(() => { void this.openBrowser(); });
      }
    }
  }

  private async loadCollections(): Promise<void> {
    this.cancelSearch();
    this.collectionRequest?.abort();
    const request = new AbortController();
    this.collectionRequest = request;
    const select = this.collectionSelect;
    if (!select) return;
    this.browseRows?.empty();
    this.browseStatus?.setText("Loading collections…");
    select.disabled = true;
    select.replaceChildren();
    select.createEl("option", { value: "", text: this.fromCollection ? "Choose a collection" : "All publications" });
    try {
      const collections = await this.actions.client(AbortSignal.any([request.signal, this.lifetime.signal])).collections(this.library);
      if (request.signal.aborted || this.lifetime.signal.aborted) return;
      const lookup = new Map(collections.map(collection => [collection.key, collection]));
      const labels = collections.map(collection => ({ collection, label: this.collectionName(collection, lookup) }));
      for (const { collection, label } of labels.sort((a, b) => a.label.localeCompare(b.label))) {
        select.createEl("option", { value: collection.key, text: label });
      }
      if (!lookup.has(this.collection)) this.collection = "";
      select.value = this.collection;
      select.disabled = false;
      this.scheduleSearch(0);
    } catch (error) {
      if (!request.signal.aborted && !this.lifetime.signal.aborted) {
        this.browseStatus?.setText(this.message(error));
        if (this.browseRows) new ButtonComponent(this.browseRows).setButtonText("Retry collections").onClick(() => { void this.loadCollections(); });
      }
    }
  }

  private collectionName(collection: Collection, lookup: Map<string, Collection>): string {
    const names = [collection.name];
    const seen = new Set([collection.key]);
    let current = lookup.get(collection.parent);
    while (current && !seen.has(current.key)) {
      names.unshift(current.name);
      seen.add(current.key);
      current = lookup.get(current.parent);
    }
    return names.join(" / ");
  }

  private scheduleSearch(delay: number): void {
    this.cancelSearch();
    this.browseRows?.empty();
    if (this.collectionSelect?.disabled) return;
    if (this.fromCollection && !this.collection) {
      this.browseStatus?.setText("Choose a collection to browse its publications.");
      return;
    }
    this.browseStatus?.setText("Loading publications…");
    this.searchTimer = window.setTimeout(() => { void this.loadPage(0); }, delay);
  }

  private async loadPage(start: number): Promise<void> {
    this.searchRequest?.abort();
    const request = new AbortController();
    this.searchRequest = request;
    const client = this.actions.client(AbortSignal.any([request.signal, this.lifetime.signal]));
    const container = this.browseRows;
    if (!container) return;
    try {
      const page = await client.sources(this.library, this.collection, this.search.trim(), start);
      if (request.signal.aborted || this.lifetime.signal.aborted) return;
      this.browseStatus?.setText(page.rows.length || page.next ? "" : "No publications found.");
      for (const source of page.rows) {
        const id = sourceKey(source.library, source.key);
        const row = container.createEl("label", { cls: "zotero-atomic-row" });
        const checkbox = row.createEl("input", { type: "checkbox" });
        checkbox.checked = this.chosen.has(id);
        const copy = row.createDiv();
        copy.createEl("strong", { text: source.title || "Untitled publication" });
        const connected = this.settings.connectedSources.some(item => item.library === source.library && item.key === source.key);
        copy.createDiv({ cls: "zotero-atomic-meta", text: [
          source.authors.join(", "), source.year, source.type, connected && "Connected"
        ].filter(Boolean).join(" · ") });
        if (this.connectMode && connected) checkbox.disabled = true;
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) this.chosen.set(id, source);
          else this.chosen.delete(id);
          this.updateChosen();
        });
      }
      const next = page.next;
      if (next !== null) {
        const button = new ButtonComponent(container).setButtonText("Load more");
        button.onClick(() => {
          button.buttonEl.remove();
          void this.loadPage(next);
        });
      }
    } catch (error) {
      if (!request.signal.aborted && !this.lifetime.signal.aborted) {
        this.browseStatus?.setText(this.message(error));
        const retry = new ButtonComponent(container).setButtonText("Retry");
        retry.onClick(() => {
          retry.buttonEl.remove();
          void this.loadPage(start);
        });
      }
    }
  }

  private updateChosen(): void {
    this.selectedCount?.setText(`Publications selected ${this.chosen.size}`);
    this.previewButton?.setDisabled(this.chosen.size === 0);
  }

  private async loadPreview(): Promise<void> {
    this.busy = true;
    this.cancelSearch();
    this.collectionRequest?.abort();
    this.contentEl.empty();
    const status = this.status(this.contentEl, "Loading PDFs and annotations…");
    const client = this.actions.client(this.lifetime.signal);
    this.previews = [];
    this.previewErrors = [];
    this.connectionPreviewIncomplete = false;
    this.files.clear();
    const sources = [...this.chosen.values()];
    try {
      for (const [index, source] of sources.entries()) {
        this.lifetime.signal.throwIfAborted();
        status.setText(`Loading publication ${index + 1} of ${sources.length}…`);
        const title = source.title || "Untitled publication";
        const group: PreviewGroup = { title, pdfs: [] };
        this.previews.push(group);
        try {
          const attachments = await client.attachments(source);
          if (!attachments.length) this.previewErrors.push(`${title} — no PDF attachments.`);
          for (const attachment of attachments) {
            try {
              const snapshot = await client.annotations(source.library, attachment.key);
              if (this.connectMode && !snapshot.complete) {
                this.connectionPreviewIncomplete = true;
                this.previewErrors.push(`${attachment.title} — Zotero could not confirm the full annotation list.`);
                continue;
              }
              const key = `${source.library}:${attachment.key}`;
              group.pdfs.push({ title: attachment.title, key, rows: snapshot.rows.map(annotation => ({ source, attachment, annotation })) });
              this.files.add(key);
            } catch (error) {
              this.connectionPreviewIncomplete = true;
              this.previewErrors.push(`${attachment.title} — ${this.message(error)}`);
            }
          }
        } catch (error) {
          this.connectionPreviewIncomplete = true;
          this.previewErrors.push(`${title} — ${this.message(error)}`);
        }
      }
      if (this.connectMode && !this.lifetime.signal.aborted) {
        this.existing = await this.actions.existing(this.lifetime.signal);
        if (!this.lifetime.signal.aborted) this.showConnectionPreview(sources);
      } else if (!this.lifetime.signal.aborted) this.showPreview();
    } finally {
      this.busy = false;
    }
  }

  private showConnectionPreview(sources: ZoteroSource[]): void {
    this.contentEl.empty();
    for (const error of this.previewErrors) this.status(this.contentEl, error);
    const footer = this.contentEl.createDiv({ cls: "zotero-atomic-footer" });
    new ButtonComponent(footer).setButtonText("Back to publications").onClick(() => { void this.openBrowser(); });
    if (this.connectionPreviewIncomplete) {
      this.status(this.contentEl, "Refresh the preview before connecting these publications.");
      new ButtonComponent(footer).setButtonText("Retry preview").onClick(() => {
        void this.loadPreview().catch(error => {
          if (!this.lifetime.signal.aborted) this.status(this.contentEl, this.message(error));
        });
      });
      return;
    }
    const selection = new Map<string, Selection>();
    const list = this.contentEl.createEl("ul", { cls: "zotero-atomic-list" });
    for (const group of this.previews) {
      let creates = 0, existing = 0, conflicts = 0;
      for (const pdf of group.pdfs) {
        for (const record of pdf.rows) {
          const id = recordId(record);
          const count = this.existing.get(id) ?? 0;
          if (selection.has(id) || !matches(record.annotation, this.settings.filters, this.settings.annotationTypes)) continue;
          if (count > 1) { conflicts++; continue; }
          if (count) existing++;
          else creates++;
          selection.set(id, { record, allowCreate: count === 0 });
        }
      }
      const row = list.createEl("li");
      row.createEl("strong", { text: group.title });
      row.createDiv({ cls: "zotero-atomic-meta", text: [
        `${creates} to create`, `${existing} already imported`, conflicts ? `${conflicts} duplicate identities` : ""
      ].filter(Boolean).join(" · ") });
    }
    const creates = [...selection.values()].filter(item => item.allowCreate).length;
    this.status(this.contentEl, `${creates} notes to create with the default import filters.`);
    this.contentEl.appendChild(footer);
    new ButtonComponent(footer).setButtonText(creates ? "Connect and import" : "Connect sources").setCta().onClick(() => {
      this.close();
      void this.actions.connect(sources, [...selection.values()]);
    });
  }

  private showPreview(): void {
    this.contentEl.empty();
    new ButtonComponent(this.contentEl).setButtonText("Back to publications").onClick(() => { void this.openBrowser(); });
    for (const error of this.previewErrors) this.status(this.contentEl, error);
    const filters = this.contentEl.createDiv();
    const pdfs = this.contentEl.createDiv({ cls: "zotero-atomic-pdfs" });
    const holder = this.contentEl.createDiv({ cls: "zotero-atomic-list zotero-atomic-preview" });
    const footer = this.contentEl.createDiv({ cls: "zotero-atomic-footer" });
    const summary = footer.createSpan();
    const clear = new ButtonComponent(footer).setButtonText("Clear shown");
    const select = new ButtonComponent(footer).setButtonText("Select shown");
    const commit = new ButtonComponent(footer).setButtonText("Import selected").setCta();
    const rows = this.previews.flatMap(group => group.pdfs.flatMap(pdf => pdf.rows));
    const visible = () => rows.filter(record => this.files.has(`${record.source.library}:${record.attachment.key}`)
      && matches(record.annotation, this.filters, this.settings.annotationTypes));
    const active = (record: AnnotationRecord) => {
      const id = recordId(record);
      const count = this.existing.get(id) ?? 0;
      return count < 2 && !this.excluded.has(id) && (count === 0 || this.explicitlySelected.has(id));
    };
    const updateSummary = () => {
      const selected = visible().filter(active);
      const creates = selected.filter(record => !this.existing.has(recordId(record))).length;
      summary.setText(`${selected.length} selected · ${creates} to create`);
      commit.setDisabled(selected.length === 0);
      return selected;
    };
    let shown = 75;
    const renderRows = () => {
      holder.empty();
      const records = visible();
      const empty = rows.length && !rows.some(record => supported(record.annotation))
        ? "No supported text annotations were found." : "No annotations match the selected PDFs and filters.";
      if (!records.length) this.status(holder, empty);
      for (const record of records.slice(0, shown)) {
        const id = recordId(record);
        const count = this.existing.get(id) ?? 0;
        const row = holder.createEl("label", { cls: "zotero-atomic-row" });
        const checkbox = row.createEl("input", { type: "checkbox" });
        checkbox.checked = active(record);
        checkbox.disabled = count > 1;
        const content = row.createDiv();
        const { annotation } = record;
        content.createEl("strong", { text: [record.attachment.title, annotation.page && `p. ${annotation.page}`].filter(Boolean).join(" · ") });
        content.createDiv({ cls: "zotero-atomic-meta", text: [
          annotation.type, annotation.color, annotation.tags.join(", "),
          count > 1 ? "Conflict: duplicate notes" : count === 1 ? "Already imported" : ""
        ].filter(Boolean).join(" · ") });
        if (annotation.text) content.createDiv({ cls: "zotero-atomic-excerpt", text: annotation.text });
        if (annotation.comment) content.createDiv({ cls: "zotero-atomic-excerpt", text: "Zotero comment: " + annotation.comment });
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) {
            this.excluded.delete(id);
            if (count) this.explicitlySelected.add(id);
          } else {
            this.excluded.add(id);
            this.explicitlySelected.delete(id);
          }
          updateSummary();
        });
      }
      if (records.length > shown) new ButtonComponent(holder).setButtonText(`Show more (${records.length - shown} remaining)`).onClick(() => {
        shown += 75;
        renderRows();
      });
      updateSummary();
    };
    filterSettings(filters, this.filters, renderRows);
    for (const group of this.previews) {
      if (!group.pdfs.length) continue;
      const field = pdfs.createEl("details", { attr: { open: true } });
      field.createEl("summary", { text: group.title });
      for (const pdf of group.pdfs) {
        const label = field.createEl("label", { cls: "zotero-atomic-pdf" });
        const checkbox = label.createEl("input", { type: "checkbox" });
        checkbox.checked = this.files.has(pdf.key);
        label.createSpan({ text: `${pdf.title} (${pdf.rows.length})` });
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) this.files.add(pdf.key);
          else this.files.delete(pdf.key);
          renderRows();
        });
      }
    }
    clear.onClick(() => { for (const record of visible()) this.excluded.add(recordId(record)); renderRows(); });
    select.onClick(() => {
      for (const record of visible()) {
        const id = recordId(record);
        this.excluded.delete(id);
        if (this.existing.has(id)) this.explicitlySelected.add(id);
      }
      renderRows();
    });
    commit.onClick(() => {
      const selection = updateSummary().map(record => ({ record, allowCreate: !this.existing.has(recordId(record)) }));
      if (!selection.length) return;
      this.close();
      void this.actions.commit(selection);
    });
    renderRows();
  }

  private status(container: HTMLElement, text: string): HTMLElement {
    return container.createEl("p", { cls: "zotero-atomic-meta", text, attr: { role: "status" } });
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : "The request failed.";
  }
}
