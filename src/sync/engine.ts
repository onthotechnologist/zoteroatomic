import { markDeleted, NoteConflict, refreshAtomic, refreshSource, renderAtomic, renderSource } from "../notes/atomic-note";
import { annotationName, availablePath, recordId, sanitizeNoteName } from "../notes/names";
import { assertIdentity, assertSourceIdentity, indexNotes, processIfChanged, type IndexedAtomic,
  type NoteFile, type NoteIndex, type NoteStore } from "../notes/store";
import { folderPath, type Settings } from "../settings";
import { ZoteroError, type ZoteroClient } from "../zotero/client";
import { identityFor, sourceKey, type AnnotationRecord, type Identity, type LibraryId, type ZoteroSource } from "../zotero/types";
import { matches, supported } from "./filters";

export interface Selection { record: AnnotationRecord; allowCreate: boolean }
export interface ReportIssue { kind: "conflict" | "error"; code: string; path?: string }
export interface Report {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  deleted: number;
  conflicts: number;
  errors: number;
  issues: ReportIssue[];
}

export function newReport(): Report {
  return { created: 0, updated: 0, unchanged: 0, skipped: 0, deleted: 0, conflicts: 0, errors: 0, issues: [] };
}

interface Target<F> {
  id: string;
  identity: Identity;
  item: string | null;
  entry?: IndexedAtomic<F>;
  selection?: Selection;
}

export class SyncEngine<F extends NoteFile> {
  private readonly report = newReport();
  private readonly sources = new Map<string, Promise<ZoteroSource | null>>();
  private readonly snapshots = new Map<string, ReturnType<ZoteroClient["annotations"]>>();
  private readonly connections = new Map<LibraryId, Promise<void>>();
  private readonly links = new Map<string, Promise<string>>();
  private readonly date: string;
  private index?: NoteIndex<F>;

  constructor(
    private readonly store: NoteStore<F>,
    private readonly zotero: Pick<ZoteroClient, "source" | "attachment" | "attachments" | "annotations" | "annotationIsGone" | "testConnection">,
    private readonly settings: Settings,
    private readonly templates: { atomic: string; source: string },
    private readonly signal?: AbortSignal,
    now: () => Date = () => new Date()
  ) {
    this.date = now().toISOString();
  }

  async run(selections?: Selection[], current?: F, connectedScope?: "connected" | "all"): Promise<Report> {
    const index = await indexNotes(this.store, this.signal);
    this.index = index;
    const targets = selections ? this.importTargets(index, selections) : this.existingTargets(index, current, connectedScope === "connected");
    if (connectedScope) targets.push(...this.importTargets(index, await this.discoverConnected(index)));
    const groups = new Map<string, Target<F>[]>();
    for (const target of targets) {
      const group = [target.identity.library, target.item, target.identity.attachment].join(":");
      const members = groups.get(group);
      if (members) members.push(target);
      else groups.set(group, [target]);
    }
    // Process one PDF at a time. This bounds requests and serializes vault writes.
    for (const group of groups.values()) {
      this.signal?.throwIfAborted();
      await this.processGroup(group);
    }
    return this.report;
  }

  private getSource(library: LibraryId, key: string): Promise<ZoteroSource | null> {
    const id = sourceKey(library, key);
    let lookup = this.sources.get(id);
    if (!lookup) {
      lookup = this.zotero.source(library, key);
      this.sources.set(id, lookup);
    }
    return lookup;
  }

  private getSnapshot(library: LibraryId, key: string): ReturnType<ZoteroClient["annotations"]> {
    const id = sourceKey(library, key);
    let lookup = this.snapshots.get(id);
    if (!lookup) {
      lookup = this.zotero.annotations(library, key);
      this.snapshots.set(id, lookup);
    }
    return lookup;
  }

  private async discoverConnected(index: NoteIndex<F>): Promise<Selection[]> {
    const selections: Selection[] = [];
    for (const connected of this.settings.connectedSources) {
      this.signal?.throwIfAborted();
      try {
        const source = await this.getSource(connected.library, connected.key);
        if (!source) {
          this.issue("error", "connected-source-unavailable");
          continue;
        }
        for (const attachment of await this.zotero.attachments(source)) {
          this.signal?.throwIfAborted();
          try {
            const snapshot = await this.getSnapshot(source.library, attachment.key);
            if (!snapshot.complete) {
              this.issue("error", "incomplete-annotation-list");
              continue;
            }
            for (const annotation of snapshot.rows) {
              const record = { source, attachment, annotation };
              const pastCutoff = connected.since === 0 || Date.parse(annotation.created) >= connected.since;
              if (index.atomic.has(recordId(record)) || !pastCutoff
                || !matches(annotation, this.settings.filters, this.settings.annotationTypes)) continue;
              selections.push({ record, allowCreate: true });
            }
          } catch (error) {
            this.capture(error);
          }
        }
      } catch (error) {
        this.capture(error);
      }
    }
    return selections;
  }

  private existingTargets(index: NoteIndex<F>, current?: F, connectedOnly = false): Target<F>[] {
    const connected = connectedOnly ? new Set(this.settings.connectedSources.map(source => sourceKey(source.library, source.key))) : null;
    for (const issue of index.issues) {
      if (!current || issue.path === current.path) this.issue(issue.kind === "read" ? "error" : "conflict", issue.kind, issue.path);
    }
    const targets: Target<F>[] = [];
    for (const [id, entries] of index.atomic) {
      if (current && !entries.some(entry => entry.file.path === current.path)) continue;
      const entry = entries[0];
      if (!entry || (connected && (!entry.item || !connected.has(sourceKey(entry.identity.library, entry.item))))) continue;
      if (entries.length > 1) {
        this.issue("conflict", "duplicate-annotation", entry.file.path);
        continue;
      }
      targets.push({ id, identity: entry.identity, item: entry.item, entry });
    }
    if (current && !targets.length && !this.report.conflicts && !this.report.errors) this.report.skipped++;
    return targets;
  }

  private importTargets(index: NoteIndex<F>, selections: Selection[]): Target<F>[] {
    const targets: Target<F>[] = [];
    const seen = new Set<string>();
    const unsafe = index.issues.some(issue => issue.kind === "read" || issue.kind === "identity");
    for (const selection of selections) {
      const id = recordId(selection.record);
      if (seen.has(id)) continue;
      seen.add(id);
      const entries = index.atomic.get(id) ?? [];
      const entry = entries[0];
      if (entries.length > 1) {
        this.issue("conflict", "duplicate-annotation", entry?.file.path);
        continue;
      }
      if (!entry && !selection.allowCreate) {
        this.report.skipped++;
        continue;
      }
      if (!entry && unsafe) {
        this.issue("conflict", "incomplete-vault-index", index.issues[0]?.path);
        continue;
      }
      if (entry && entry.item !== selection.record.source.key) {
        this.issue("conflict", "publication-identity", entry.file.path);
        continue;
      }
      targets.push({ id, identity: identityFor(selection.record), item: selection.record.source.key, entry, selection });
    }
    return targets;
  }

  private async processGroup(group: Target<F>[]): Promise<void> {
    const first = group[0];
    if (!first?.item) {
      for (const target of group) this.issue("conflict", "publication-identity", target.entry?.file.path);
      return;
    }
    const { library, attachment: key } = first.identity;
    try {
      const source = await this.getSource(library, first.item);
      const attachment = source ? await this.zotero.attachment(library, key, first.item) : null;
      if (!source || !attachment) {
        // A missing group returns 404 for every item. Verify the library before interpreting absence.
        let connection = this.connections.get(library);
        if (!connection) {
          connection = this.zotero.testConnection(library);
          this.connections.set(library, connection);
        }
        await connection;
        for (const target of group) await this.confirmAbsence(target);
        return;
      }
      const snapshot = await this.getSnapshot(library, key);
      const byKey = new Map(snapshot.rows.map(annotation => [annotation.key, annotation]));
      for (const target of group) {
        this.signal?.throwIfAborted();
        const annotation = byKey.get(target.identity.annotation);
        if (annotation) {
          await this.processTarget(target, { source, attachment, annotation }, false);
        } else {
          if (target.entry && !snapshot.complete) {
            this.issue("error", "incomplete-annotation-list", target.entry.file.path);
          } else {
            await this.confirmAbsence(target);
          }
        }
      }
    } catch (error) {
      this.signal?.throwIfAborted();
      for (const target of group) this.capture(error, target.entry?.file.path);
    }
  }

  private async confirmAbsence(target: Target<F>): Promise<void> {
    this.signal?.throwIfAborted();
    if (!target.entry) {
      this.report.skipped++;
      return;
    }
    try {
      if (await this.zotero.annotationIsGone(target.identity.library, target.identity.annotation)) {
        await this.processTarget(target, undefined, true);
      } else {
        this.issue("error", "annotation-missing-from-list", target.entry.file.path);
      }
    } catch (error) {
      this.capture(error, target.entry.file.path);
    }
  }

  private async processTarget(target: Target<F>, record: AnnotationRecord | undefined, gone: boolean): Promise<void> {
    this.signal?.throwIfAborted();
    try {
      const file = target.entry?.file;
      if (gone && file) {
        const changed = await processIfChanged(this.store, file, content => {
          assertIdentity(content, target.id);
          this.signal?.throwIfAborted();
          return markDeleted(content, this.date);
        });
        if (changed) this.report.deleted++;
        else this.report.unchanged++;
        return;
      }
      if (!record || (!file && (!target.selection?.allowCreate || !supported(record.annotation)
        || !this.settings.annotationTypes.includes(record.annotation.type)))) {
        this.report.skipped++;
        return;
      }
      let link: string | undefined;
      if (this.settings.sourceNotes) link = await this.sourceLink(record.source);
      this.signal?.throwIfAborted();
      if (file) {
        const changed = await processIfChanged(this.store, file, content => {
          assertIdentity(content, target.id);
          this.signal?.throwIfAborted();
          return refreshAtomic(content, record, this.date, link);
        });
        if (changed) this.report.updated++;
        else this.report.unchanged++;
      } else {
        const name = annotationName(record, this.settings, this.date);
        const folder = folderPath(this.settings.atomicFolder);
        await this.create(folder, name, target.id, renderAtomic(record, this.templates.atomic, this.date, link));
        this.report.created++;
      }
    } catch (error) {
      this.capture(error, target.entry?.file.path);
    }
  }

  private async sourceLink(source: ZoteroSource): Promise<string> {
    const id = sourceKey(source.library, source.key);
    let lookup = this.links.get(id);
    if (!lookup) {
      lookup = this.upsertSource(source, id);
      this.links.set(id, lookup);
    }
    return lookup;
  }

  private async upsertSource(source: ZoteroSource, id: string): Promise<string> {
    const sources = this.index?.sources.get(id) ?? [];
    if (sources.length > 1) throw new NoteConflict("Multiple source notes have the same Zotero publication ID.");
    let file = sources[0];
    this.signal?.throwIfAborted();
    if (file) {
      await processIfChanged(this.store, file, content => {
        assertSourceIdentity(content, id);
        this.signal?.throwIfAborted();
        return refreshSource(content, source, this.date);
      });
    } else {
      if (this.index?.issues.some(issue => issue.kind !== "block")) throw new NoteConflict("The vault index is incomplete.");
      const folder = folderPath(this.settings.sourceFolder);
      const name = sanitizeNoteName(source.title, "Source " + source.key);
      file = await this.create(folder, name, id, renderSource(source, this.templates.source, this.date));
      this.index?.sources.set(id, [file]);
    }
    return "[[" + file.path.slice(0, -3) + "]]";
  }

  private async create(folder: string, name: string, id: string, content: string): Promise<F> {
    const path = availablePath(folder, name, id, candidate => this.store.exists(candidate));
    this.signal?.throwIfAborted();
    // A competing native vault write cannot be overwritten by create().
    return this.store.create(path, content);
  }

  private capture(error: unknown, path?: string): void {
    this.signal?.throwIfAborted();
    if (error instanceof NoteConflict) this.issue("conflict", error.message, path);
    else this.issue("error", error instanceof ZoteroError ? error.code : "vault-or-template", path);
  }

  private issue(kind: ReportIssue["kind"], code: string, path?: string): void {
    if (kind === "conflict") this.report.conflicts++;
    else this.report.errors++;
    if (this.report.issues.length < 50) this.report.issues.push({ kind, code, path });
  }
}
