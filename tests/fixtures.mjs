import { DEFAULT_SETTINGS } from "../src/settings.ts";
import { ZoteroClient } from "../src/zotero/client.ts";
import { asItem, normalizeAnnotation, normalizeAttachment, normalizeSource } from "../src/zotero/normalize.ts";
import { SyncEngine } from "../src/sync/engine.ts";

export const STAMP = "2026-12-14T10:00:00.000Z";
export const LIB = "users/0";
export const ITEM = "SOURCE01";
export const PDF = "ATTACH01";
export const PDF2 = "ATTACH02";
export const ANN = "ANNOTE01";
export const ANN2 = "ANNOTE02";
export const ANN3 = "ANNOTE03";

function item(key, itemType, fields) { return { key, version: 1, data: { key, itemType, ...fields } }; }

export const article = item(ITEM, "journalArticle", {
  title: "Исследование: «The effect»", creators: [
    { creatorType: "author", firstName: "Jo", lastName: "Rivera" },
    { creatorType: "author", name: "Лаборатория" },
    { creatorType: "editor", name: "Editor" }
  ], date: "2025-11", publicationTitle: "Journal of Practice", volume: "10", issue: "3", DOI: "10.0000/example"
});
export const book = item("SOURCE02", "book", { title: "Book", publisher: "Press", ISBN: "978-23-456" });
export const chapter = item("SOURCE03", "bookSection", { title: "Chapter", bookTitle: "Collected Essays", pages: "12–20" });
export const other = item("SOURCE04", "computerProgram", { title: "Software as Literature" });
export const attachment = item(PDF, "attachment", { parentItem: ITEM, title: "Paper PDF", contentType: "application/pdf", filename: "paper.pdf" });
export const attachment2 = item(PDF2, "attachment", { parentItem: ITEM, title: "Supplement PDF", contentType: "application/pdf" });
export const note = item("IGNORED1", "note", { title: "Zotero note" });

export function annotation(key = ANN, parentItem = PDF, fields = {}) {
  return item(key, "annotation", {
    parentItem, annotationType: "highlight", annotationText: "Quotation.", annotationComment: "Research idea",
    annotationColor: "#a28ae5", annotationPageLabel: "xiv", annotationSortIndex: "00002|000001|00000",
    annotationPosition: '{"pageIndex":2}', dateAdded: "2026-01-02T00:00:00Z",
    dateModified: "2026-01-03T00:00:00Z", tags: [{ tag: "atomic" }], ...fields
  });
}

export function record(source = article, pdf = attachment, ann = annotation(), library = LIB) {
  return {
    source: normalizeSource(asItem(source), library), attachment: normalizeAttachment(asItem(pdf)), annotation: normalizeAnnotation(asItem(ann))
  };
}

export class Store {
  files = [];
  writes = 0;
  afterCreate;
  beforeProcess;
  list() { return this.files.slice(); }
  async read(file) { return file.content; }
  exists(path) { return this.files.some(file => file.path.toLowerCase() === path.toLowerCase()); }
  async create(path, content) {
    if (this.exists(path)) throw new Error("Collision");
    const file = { path, content };
    this.files.push(file);
    this.writes++;
    this.afterCreate?.();
    return file;
  }
  async process(file, change) {
    this.beforeProcess?.(file);
    file.content = change(file.content);
    this.writes++;
  }
}

export function apiFixture() {
  const sources = [article, book, chapter, other, note];
  const pdfs = [attachment, attachment2];
  const annotations = [annotation(), annotation(ANN2), annotation(ANN3, PDF2)];
  const calls = [];
  const state = { offline: false, disabled: false, withoutTotal: false, truncated: false, omitFromList: "", failPath: "", libraryExists: true };
  const make = (payload, headers = {}, status = 200) => ({ status, headers, text: JSON.stringify(payload) });
  const transport = async target => {
    const url = new URL(target);
    const path = url.pathname;
    calls.push(url);
    if (state.offline) throw new Error("ECONNREFUSED");
    if (state.disabled) return make({}, {}, 403);
    if (state.failPath && path.endsWith(state.failPath)) return make({}, {}, 500);
    if (!state.libraryExists) return make({}, {}, 404);
    const rows = rowsFor(path);
    if (rows !== undefined) {
      const start = Number(url.searchParams.get("start") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const window = rows.slice(start, start + limit);
      const headers = { "last-modified-version": "42" };
      if (!state.withoutTotal) headers["total-results"] = String(rows.length);
      if (state.truncated && path.endsWith("children")) return make(window.slice(0, -1), headers);
      return make(window, headers);
    }
    const key = path.split("/").at(-1);
    const found = [...sources, ...pdfs, ...annotations].find(row => row.key === key);
    return found ? make(found) : make({}, {}, 404);
  };
  function rowsFor(path) {
    if (path.endsWith("/groups")) return [{ id: 42, data: { name: "Research team" } }];
    if (path.endsWith("/collections")) return [{ key: "COLLECT1", data: { name: "Methods" } }];
    if (path.endsWith("/items/top")) {
      return path.includes("/collections/") ? sources.slice(0, 1) : sources;
    }
    if (path.endsWith("/children")) {
      const parent = path.split("/").at(-2);
      return pdfs.filter(row => row.data.parentItem === parent)
        .concat(annotations.filter(row => row.data.parentItem === parent && row.key !== state.omitFromList));
    }
  }
  return { sources, pdfs, annotations, calls, state, client: new ZoteroClient(transport), transport };
}

export function run(store, api, { items, current, overrides, signal, date = STAMP, connectedScope } = {}) {
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...overrides };
  const engine = new SyncEngine(store, api.client, settings,
    { atomic: settings.atomicTemplate, source: settings.sourceTemplate }, signal, () => new Date(date));
  return engine.run(items?.map(value => value.record ? value : { record: value, allowCreate: true }), current, connectedScope);
}
