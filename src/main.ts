import { Notice, Plugin, type TFile } from "obsidian";
import { readProperties } from "./notes/atomic-note";
import { ObsidianStore } from "./notes/obsidian-store";
import { indexNotes } from "./notes/store";
import { DEFAULT_SETTINGS, type Settings } from "./settings";
import { ZoteroAtomicSettingsTab } from "./settings-tab";
import { SyncEngine, type Report, type Selection } from "./sync/engine";
import { ImportModal } from "./ui/import-modal";
import { DetailModal, formatReport } from "./ui/report";
import { ZoteroClient, ZoteroError } from "./zotero/client";
import { isRecord } from "./zotero/normalize";
import { isLibraryId, KEY, sourceKey, type ZoteroSource } from "./zotero/types";

type RunMode = "manual" | "background" | "startup" | "import" | "connected";

const ISSUE_LABELS: Record<string, string> = {
  "duplicate-annotation": "Multiple notes have the same annotation identity.",
  "incomplete-vault-index": "Resolve the unreadable file or invalid Zotero identity before creating notes.",
  "connected-source-unavailable": "A connected publication is unavailable in Zotero.",
  "publication-identity": "The stored publication identity is missing or inconsistent.",
  "incomplete-annotation-list": "Zotero did not confirm a complete annotation list.",
  "annotation-missing-from-list": "The annotation exists but was missing from the list.",
  "vault-or-template": "Check the vault destination and validate the templates in Settings.",
  offline: "Zotero is unreachable or timed out.",
  disabled: "Zotero’s local API is disabled.",
  partial: "Zotero returned incomplete or inconsistent data.",
  http: "The Zotero API request failed.",
  read: "Could not read the file.",
  identity: "Check the Zotero identity and YAML frontmatter."
};

export default class ZoteroAtomic extends Plugin {
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  private readonly lifetime = new AbortController();
  private activeRun?: Promise<void>;
  private ready = false;
  private timer?: number;
  private modal?: ImportModal;
  private saveQueue: Promise<void> = Promise.resolve();
  private lastReport?: Report;
  private lastRun?: { at: string; mode: RunMode; failure?: string };

  async onload(): Promise<void> {
    this.settings = this.readSettings(await this.loadData() as unknown);
    this.addSettingTab(new ZoteroAtomicSettingsTab(this.app, this));
    this.addCommand({ id: "import-annotations", name: "Import annotations", callback: () => this.openImport(false) });
    this.addCommand({ id: "import-from-collection", name: "Import from collection", callback: () => this.openImport(true) });
    this.addCommand({ id: "connect-sources", name: "Connect Zotero sources", callback: () => this.openImport(false, true) });
    this.addCommand({ id: "sync-connected", name: "Sync connected sources now", callback: () => this.syncConnected() });
    this.addCommand({ id: "sync-existing", name: "Sync existing notes", callback: () => { void this.run("manual"); } });
    this.addCommand({ id: "sync-current", name: "Sync current note", checkCallback: checking => {
      const file = this.app.workspace.getActiveFile();
      if (file?.extension !== "md") return false;
      if (!checking) void this.run("manual", undefined, file);
      return true;
    } });
    this.addCommand({ id: "open-source", name: "Open source in Zotero", checkCallback: checking => {
      const file = this.app.workspace.getActiveFile();
      if (file?.extension !== "md") return false;
      if (!checking) void this.openSource(file);
      return true;
    } });
    this.addCommand({ id: "test-connection", name: "Test connection", callback: () => { void this.testConnection(); } });
    this.app.workspace.onLayoutReady(() => {
      if (this.lifetime.signal.aborted) return;
      this.ready = true;
      this.resetTimer();
      if (this.settings.startup) void this.run("startup");
    });
  }

  onunload(): void {
    this.lifetime.abort();
    this.modal?.close();
    if (this.timer !== undefined) window.clearInterval(this.timer);
  }

  private readSettings(raw: unknown): Settings {
    const defaults = structuredClone(DEFAULT_SETTINGS);
    if (!isRecord(raw)) return defaults;
    for (const [key, value] of Object.entries(defaults) as [keyof Settings, Settings[keyof Settings]][]) {
      const stored = raw[key];
      if (typeof value === "string" && typeof stored === "string") Object.assign(defaults, { [key]: stored });
      if (typeof value === "boolean" && typeof stored === "boolean") Object.assign(defaults, { [key]: stored });
    }
    const interval = raw.interval;
    if (typeof interval === "number" && Number.isInteger(interval) && interval >= 1 && interval <= 1440) defaults.interval = interval;
    const types = raw.annotationTypes;
    if (Array.isArray(types)) defaults.annotationTypes = types.filter((item): item is string => typeof item === "string");
    if (Array.isArray(raw.connectedSources)) {
      const connected = new Set<string>();
      for (const candidate of raw.connectedSources as unknown[]) {
        if (!isRecord(candidate)) continue;
        const { library, key, title, since } = candidate;
        if (!isLibraryId(library) || typeof key !== "string" || !KEY.test(key) || typeof title !== "string"
          || typeof since !== "number" || !Number.isSafeInteger(since) || since < 0) continue;
        const id = sourceKey(library, key);
        if (connected.has(id)) continue;
        connected.add(id);
        defaults.connectedSources.push({ library, key, title, since });
      }
    }
    const filters = raw.filters;
    if (isRecord(filters)) {
      defaults.filters.mode = filters.mode === "selective" ? "selective" : "all";
      defaults.filters.commented = filters.commented === true;
      for (const key of ["colors", "tags", "types"] as const) {
        const values = filters[key];
        if (Array.isArray(values)) defaults.filters[key] = values.filter((value): value is string => typeof value === "string");
      }
    }
    return defaults;
  }

  saveSettings(timerChanged = false): void {
    const snapshot = structuredClone(this.settings);
    this.saveQueue = this.saveQueue.catch(() => undefined).then(() => this.saveData(snapshot));
    void this.saveQueue.catch(() => { if (!this.lifetime.signal.aborted) new Notice("Zotero Atomic could not save its settings."); });
    if (timerChanged) this.resetTimer();
  }

  private resetTimer(): void {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
    if (!this.ready || (!this.settings.background && !this.settings.connectedSources.length)) return;
    this.timer = window.setInterval(() => { void this.run("background"); }, this.settings.interval * 60_000);
  }

  createStore(): ObsidianStore { return new ObsidianStore(this.app.vault); }

  private client(signal = this.lifetime.signal): ZoteroClient {
    return new ZoteroClient(undefined, AbortSignal.any([signal, this.lifetime.signal]));
  }

  async testConnection(showNotice = true): Promise<string> {
    let result: string;
    try {
      await this.client().testConnection();
      result = "Connected to the local Zotero API.";
    } catch (error) {
      result = error instanceof ZoteroError ? error.message : "The connection test was interrupted.";
    }
    if (showNotice && !this.lifetime.signal.aborted) new Notice(result);
    return result;
  }

  connectSourcesPicker(): void { this.openImport(false, true); }

  syncConnected(): void { void this.run("connected"); }

  disconnectSource(library: ZoteroSource["library"], key: string): void {
    this.settings.connectedSources = this.settings.connectedSources.filter(source => source.library !== library || source.key !== key);
    this.saveSettings(true);
  }

  private async connectSources(sources: ZoteroSource[], initial: Selection[]): Promise<void> {
    const connected = new Set(this.settings.connectedSources.map(source => sourceKey(source.library, source.key)));
    const added = new Set<string>();
    for (const { library, key, title } of sources) {
      const id = sourceKey(library, key);
      if (connected.has(id)) continue;
      connected.add(id);
      this.settings.connectedSources.push({ library, key, title, since: 0 });
      added.add(id);
    }
    if (!added.size) {
      new Notice("These publications are already connected.");
      return;
    }
    this.saveSettings();
    try {
      await this.saveQueue;
    } catch {
      this.settings.connectedSources = this.settings.connectedSources.filter(
        entry => !added.has(sourceKey(entry.library, entry.key))
      );
      return; // saveSettings reports the write failure.
    }
    if (this.lifetime.signal.aborted) return;
    this.resetTimer();
    new Notice(`${added.size} publications connected. Auto-import every ${this.settings.interval} min.`);
    const selections = initial.filter(({ record }) => added.has(sourceKey(record.source.library, record.source.key)));
    if (!selections.length) return;
    while (this.activeRun && !this.lifetime.signal.aborted) await this.activeRun;
    await this.run("import", selections);
  }

  private openImport(fromCollection: boolean, connect = false): void {
    if (this.activeRun) {
      new Notice("Zotero Atomic is already syncing.");
      return;
    }
    this.modal?.close();
    this.modal = new ImportModal(this.app, structuredClone(this.settings), {
      client: signal => this.client(signal),
      existing: async signal => {
        const index = await indexNotes(this.createStore(), signal);
        return new Map([...index.atomic].map(([key, entries]) => [key, entries.length]));
      },
      commit: selections => this.run("import", selections),
      connect: (sources, selections) => this.connectSources(sources, selections)
    }, fromCollection, connect);
    this.modal.open();
  }

  private run(mode: RunMode, selections?: Selection[], current?: TFile): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    const automatic = mode === "background" || mode === "startup";
    if (this.activeRun) {
      if (!automatic) new Notice("Zotero Atomic is already syncing. Try again after it completes.");
      return Promise.resolve();
    }
    this.activeRun = this.runSync(mode, automatic, selections, current).finally(() => { this.activeRun = undefined; });
    return this.activeRun;
  }

  private async runSync(mode: RunMode, automatic: boolean, selections?: Selection[], current?: TFile): Promise<void> {
    this.lastRun = { at: new Date().toISOString(), mode };
    this.lastReport = undefined;
    try {
      const settings = structuredClone(this.settings);
      const discover = (automatic || mode === "connected") && settings.connectedSources.length > 0;
      const connectedScope = discover
        ? (mode === "connected" || (mode === "background" && !settings.background) ? "connected" : "all")
        : undefined;
      if (mode === "connected" && !discover) {
        new Notice("Connect a publication first.");
        return;
      }
      if (!selections && !discover) settings.atomicTemplateFile = "";
      const store = this.createStore();
      const templates = await store.templates(settings);
      const engine = new SyncEngine(store, this.client(), settings, templates, this.lifetime.signal);
      const report = await engine.run(selections, current, connectedScope);
      this.lifetime.signal.throwIfAborted();
      this.lastReport = report;
      if (settings.debug) console.debug("Zotero Atomic", formatReport(report));
      if (!automatic || settings.notices) new Notice(formatReport(report), 8000);
      if (!automatic && report.issues.length) {
        new DetailModal(this.app, "Zotero Atomic sync report", formatReport(report), report.issues.map(issue => {
          const label = ISSUE_LABELS[issue.code] ?? issue.code;
          return issue.path ? issue.path + " · " + label : label;
        })).open();
      }
    } catch (error) {
      if (this.lifetime.signal.aborted) return;
      this.lastRun.failure = error instanceof ZoteroError ? error.code : "setup";
      if (!automatic || this.settings.notices) {
        new Notice(error instanceof Error ? error.message : "Zotero Atomic sync failed.", 8000);
      }
    }
  }

  private async openSource(file: TFile): Promise<void> {
    try {
      const properties = readProperties(await this.app.vault.cachedRead(file));
      const link = properties?.zotero_annotation_url || properties?.zotero_item_url;
      if (typeof link !== "string" || !/^zotero:\/\/(?:select|open-pdf)\/(?:library|groups\/[1-9]\d*)\/items\/[A-Z0-9]{8}(?:\?(?:page=\d+&)?annotation=[A-Z0-9]{8})?$/u.test(link)) {
        new Notice("This note has no valid Zotero source link.");
        return;
      }
      window.open(link, "_blank");
    } catch {
      new Notice("Could not read the Zotero link from this note.");
    }
  }

  async inspectIntegrity(): Promise<void> {
    try {
      const index = await indexNotes(this.createStore(), this.lifetime.signal, true);
      const issues = index.issues.map(issue => `${issue.path} · ${issue.kind === "block" ? "Managed block needs recovery" : ISSUE_LABELS[issue.kind]}`);
      for (const group of [...index.atomic.values(), ...index.sources.values()]) {
        if (group.length > 1) issues.push("Duplicate identity · " + group.map(entry =>
          "file" in entry ? entry.file.path : entry.path).join(", "));
      }
      new DetailModal(this.app, "Zotero Atomic integrity", `${index.atomic.size} annotation identities · ${issues.length} issues`, issues.slice(0, 100)).open();
    } catch {
      if (!this.lifetime.signal.aborted) new Notice("Integrity check could not finish.");
    }
  }

  async exportDiagnostics(): Promise<void> {
    try {
      const report = this.lastReport;
      const stats = report && {
        created: report.created, updated: report.updated, unchanged: report.unchanged, skipped: report.skipped,
        deleted: report.deleted, conflicts: report.conflicts, errors: report.errors
      };
      const issueSample = report?.issues.map(issue => ({
        kind: issue.kind,
        code: Object.prototype.hasOwnProperty.call(ISSUE_LABELS, issue.code) ? issue.code : "managed-content"
      })) ?? [];
      const path = `Zotero Atomic diagnostics ${Date.now()}.json`;
      await this.createStore().create(path, JSON.stringify({
        plugin: this.manifest.id, version: this.manifest.version, run: this.lastRun ?? null, stats: stats ?? null, issueSample
      }, null, 2) + "\n");
      new Notice("Created " + path);
    } catch {
      new Notice("Could not write diagnostics to the vault.");
    }
  }
}
