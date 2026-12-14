import { test } from "node:test";
import assert from "node:assert/strict";
import { readProperties, BEGIN, END } from "../src/notes/atomic-note.ts";
import { indexNotes } from "../src/notes/store.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";
import { matches } from "../src/sync/filters.ts";
import { ZoteroClient } from "../src/zotero/client.ts";
import {
  ANN, ANN2, ANN3, ITEM, PDF, PDF2, annotation, article, attachment, attachment2, apiFixture,
  book, chapter, other, record, run, Store, STAMP
} from "./fixtures.mjs";

test("import creates one note per article annotation across PDFs, and reimport skips unchanged", async () => {
  const store = new Store(), api = apiFixture();
  const items = [record(), record(article, attachment, annotation(ANN2)), record(article, attachment2, annotation(ANN3, PDF2))];
  const first = await run(store, api, { items });
  assert.equal(first.created, 3);
  assert.equal(first.errors, 0);
  assert.equal(store.files.length, 3);
  assert.equal(readProperties(store.files[2].content).zotero_attachment_key, PDF2);
  assert.equal(readProperties(store.files[0].content).source, undefined);
  const again = await run(store, api, { items, date: "2026-12-14T11:00:00.000Z" });
  assert.equal(again.unchanged, 3);
  assert.equal(store.writes, 3);
  assert.equal(readProperties(store.files[0].content).last_synced_at, STAMP);
});

test("browse sources by collection without admitting service objects, import books, chapters and other types", async () => {
  const api = apiFixture(), store = new Store();
  assert.deepEqual((await api.client.libraries()).map(library => library.id), ["users/0", "groups/42"]);
  assert.equal((await api.client.collections("users/0"))[0].name, "Methods");
  const result = await api.client.sources("users/0", "", "2025");
  assert.deepEqual(result.rows.map(row => row.type), ["journalArticle", "book", "bookSection", "computerProgram"]);
  assert.equal(api.calls.at(-1).searchParams.get("qmode"), "titleCreatorYear");
  assert.equal(api.calls.at(-1).searchParams.get("q"), "2025");
  assert.equal((await api.client.sources("users/0", "COLLECT1", "")).rows.length, 1);
  const byType = [book, chapter, other];
  const items = byType.map((source, i) => {
    const pdf = structuredClone(attachment);
    pdf.key = pdf.data.key = "BOOKPDF" + i;
    pdf.data.parentItem = source.key;
    const ann = annotation("BOOKANN" + i, pdf.key);
    api.pdfs.push(pdf);
    api.annotations.push(ann);
    return record(source, pdf, ann);
  });
  assert.equal((await run(store, api, { items })).created, 3);
  const props = store.files.map(file => readProperties(file.content));
  assert.equal(props[0].isbn, "978-23-456");
  assert.equal(props[1].publication, "Collected Essays");
  assert.equal(props[2].date, null);
  assert.equal(props[2].year, null);
});

test("renaming, moving and editing a note preserve its identity and independent user content", async () => {
  const api = apiFixture(), store = new Store();
  await run(store, api, { items: [record()] });
  const file = store.files[0];
  file.path = "Research/Custom name.md";
  file.content = file.content.replace("title: Research idea", "title: User title").replace("status: inbox", "status: done")
    .replace("tags: []", "tags: [research]").replace("## Notes", "## Notes\n\nIndependent thought\n[[Another note]]");
  api.annotations[0].data.annotationComment = "Changed in Zotero";
  store.beforeProcess = note => { note.content += "\nLive editor addition\n"; };
  assert.equal((await run(store, api, { current: file })).updated, 1);
  file.path = "Elsewhere/Independent/Custom name.md";
  api.annotations[0].data.annotationText = "Revised quotation";
  assert.equal((await run(store, api)).updated, 1);
  assert.equal(store.files.length, 1);
  assert.equal(file.path, "Elsewhere/Independent/Custom name.md");
  assert.match(file.content, /Changed in Zotero|Revised quotation/u);
  assert.match(file.content, /Independent thought\n\[\[Another note\]\]/u);
  assert.match(file.content, /Live editor addition/u);
  const props = readProperties(file.content);
  assert.equal(props.title, "User title");
  assert.equal(props.status, "done");
  assert.deepEqual(props.tags, ["research"]);
});

test("annotation deletion is explicit, reversible and idempotent without deleting files", async () => {
  const api = apiFixture(), store = new Store();
  await run(store, api, { items: [record()] });
  const [removed] = api.annotations.splice(0, 1);
  const file = store.files[0];
  const before = file.content.split(END)[1];
  assert.equal((await run(store, api)).deleted, 1);
  assert.equal(readProperties(file.content).source_deleted, true);
  assert.equal(file.content.split(END)[1], before);
  assert.equal((await run(store, api)).unchanged, 1);
  api.annotations.push(removed);
  assert.equal((await run(store, api)).updated, 1);
  assert.equal(readProperties(file.content).source_deleted, false);
  assert.equal(store.files.length, 1);
});

test("offline, disabled, malformed, missing total, and stale listings cannot mark deletion", async () => {
  const api = apiFixture(), store = new Store();
  await run(store, api, { items: [record()] });
  const original = store.files[0].content;
  for (const key of ["offline", "disabled", "truncated"]) {
    api.state[key] = true;
    const result = await run(store, api);
    assert.equal(result.errors, 1, key);
    assert.equal(result.deleted, 0, key);
    api.state[key] = false;
  }
  api.state.omitFromList = ANN;
  assert.equal((await run(store, api)).errors, 1);
  api.state.withoutTotal = true;
  api.annotations.splice(0, 1);
  assert.equal((await run(store, api)).errors, 1);
  assert.equal(store.files[0].content, original);
  assert.equal(store.writes, 1);
});

test("whole attachment and publication deletions require a reachable library", async () => {
  const api = apiFixture(), store = new Store();
  await run(store, api, { items: [record()] });
  api.state.libraryExists = false;
  assert.equal((await run(store, api)).errors, 1);
  assert.equal(readProperties(store.files[0].content).source_deleted, false);
  api.state.libraryExists = true;
  api.pdfs.splice(0, 1);
  assert.equal((await run(store, api)).errors, 1);
  assert.equal(readProperties(store.files[0].content).source_deleted, false);
  const oldAnnotation = api.annotations[0];
  api.annotations[0] = { ...oldAnnotation, data: { ...oldAnnotation.data, deleted: 1 } };
  assert.equal((await run(store, api)).deleted, 1);
  assert.equal(readProperties(store.files[0].content).source_deleted, true);
  api.pdfs.unshift(attachment);
  api.annotations[0] = oldAnnotation;
  assert.equal((await run(store, api)).updated, 1);
  api.sources.splice(0, 1);
  api.annotations.splice(0, 1);
  assert.equal((await run(store, api)).deleted, 1);
});

test("filter changes only control creation; existing notes continue syncing", async () => {
  const api = apiFixture(), store = new Store();
  const items = [record(), record(article, attachment, annotation(ANN2))];
  api.annotations[1].data.annotationColor = "#ffd400";
  const filters = { mode: "selective", colors: ["#a28ae5"], tags: [], types: [], commented: false };
  const chosen = items.map((item, index) => index ? record(article, attachment, api.annotations[1]) : item)
    .filter(({ annotation: data }) => matches(data, filters, DEFAULT_SETTINGS.annotationTypes));
  assert.equal((await run(store, api, { items: chosen })).created, 1);
  api.annotations[0].data.annotationComment = "Changed";
  filters.colors = ["#ffd400"];
  const report = await run(store, api, { overrides: { filters, annotationTypes: ["note"] } });
  assert.equal(report.updated, 1);
  assert.equal(report.deleted, 0);
  assert.equal(store.files.length, 1);
});

test("duplicate IDs and damaged managed blocks are conflicts with no file writes", async () => {
  const api = apiFixture(), store = new Store();
  await run(store, api, { items: [record()] });
  const file = store.files[0];
  const backup = await store.create("Copied.md", file.content);
  api.annotations[0].data.annotationText = "Revision";
  assert.equal((await run(store, api, { current: file })).conflicts, 1);
  assert.equal((await run(store, api, { items: [record()] })).conflicts, 1);
  store.files.splice(store.files.indexOf(backup), 1);
  file.content = file.content.replace(BEGIN, "");
  const broken = file.content;
  assert.equal((await run(store, api)).conflicts, 1);
  assert.equal(file.content, broken);
  assert.equal((await indexNotes(store, undefined, true)).issues[0].kind, "block");
  assert.equal(store.writes, 2);
});

test("interrupted import safely resumes with no duplicates", async () => {
  const api = apiFixture(), store = new Store(), controller = new AbortController();
  const items = [record(), record(article, attachment, annotation(ANN2))];
  store.afterCreate = () => controller.abort();
  await assert.rejects(run(store, api, { items, signal: controller.signal }), { name: "AbortError" });
  assert.equal(store.files.length, 1);
  store.afterCreate = undefined;
  const report = await run(store, api, { items });
  assert.equal(report.created, 1);
  assert.equal(report.unchanged, 1);
  assert.equal(store.files.length, 2);
});

test("source notes are optional, linked by stable identity and repaired after rename", async () => {
  const api = apiFixture(), store = new Store();
  const overrides = { sourceNotes: true, sourceFolder: "References" };
  const items = [record(), record(article, attachment, annotation(ANN2))];
  assert.equal((await run(store, api, { items, overrides })).created, 2);
  assert.equal(store.files.length, 3);
  const source = store.files.find(file => readProperties(file.content).type === "zotero-source");
  const atomic = store.files.filter(file => file !== source);
  assert.equal(readProperties(atomic[0].content).source, "[[" + source.path.slice(0, -3) + "]]");
  source.path = "Archive/Renamed source.md";
  const again = await run(store, api, { overrides });
  assert.equal(again.updated, 2);
  assert.equal(readProperties(atomic[0].content).source, "[[Archive/Renamed source]]");
  assert.equal(readProperties(atomic[1].content).source_title, article.data.title);
  assert.equal(store.files.length, 3);
});

test("full pages are read, and a count or version change rejects an annotation snapshot", async () => {
  const api = apiFixture();
  api.annotations.splice(0, api.annotations.length,
    ...Array.from({ length: 205 }, (_, index) => annotation("A" + String(index).padStart(7, "0"))));
  const result = await api.client.annotations("users/0", PDF);
  assert.equal(result.rows.length, 205);
  assert.equal(result.complete, true);
  assert.deepEqual(api.calls.map(call => call.searchParams.get("start")), ["0", "100", "200"]);
  const inconsistent = new ZoteroClient(async url => {
    const response = await api.transport(url);
    if (new URL(url).searchParams.get("start") === "100") response.headers["last-modified-version"] = "43";
    return response;
  });
  await assert.rejects(inconsistent.annotations("users/0", PDF), { code: "partial" });
});

test("a removed preview target is skipped and an existing-only selection cannot recreate a note", async () => {
  const api = apiFixture(), store = new Store();
  const retry = await run(store, api, { items: [{ record: record(), allowCreate: false }] });
  assert.equal(retry.skipped, 1);
  api.annotations.splice(0, 1);
  const removed = await run(store, api, { items: [record()] });
  assert.equal(removed.skipped, 1);
  assert.equal(store.files.length, 0);
});

test("connected sources import new matching annotations across PDFs without importing historic highlights", async () => {
  const api = apiFixture(), store = new Store();
  const since = Date.parse("2026-12-01T10:00:00Z");
  const connectedSources = [{ library: "users/0", key: ITEM, title: "Article", since }];
  api.annotations[1].data.dateAdded = "2026-12-02T10:00:00Z";
  api.annotations[2].data.dateAdded = "2026-12-02T10:00:00Z";
  api.annotations[2].data.annotationColor = "#ffd400";
  const filters = { mode: "selective", colors: ["#a28ae5"], tags: [], types: [], commented: false };
  const options = { overrides: { connectedSources, filters }, connectedScope: "connected" };
  assert.equal((await run(store, api, options)).created, 1);
  assert.equal(readProperties(store.files[0].content).annotation_key, ANN2);

  api.annotations[1].data.annotationColor = "#ffd400";
  api.annotations[1].data.annotationComment = "New Zotero comment";
  api.annotations[2].data.annotationColor = "#a28ae5";
  store.files[0].path = "Renamed and moved.md";
  const next = await run(store, api, options);
  assert.equal(next.created, 1);
  assert.equal(next.updated, 1);
  assert.equal(readProperties(store.files[1].content).zotero_attachment_key, PDF2);
  assert.match(store.files[0].content, /New Zotero comment/);
  assert.equal(store.files[0].path, "Renamed and moved.md");
  assert.equal((await run(store, api, options)).unchanged, 2);
});

test("connected sources recover after an API outage and disconnection stops new imports", async () => {
  const api = apiFixture(), store = new Store();
  const connectedSources = [{ library: "users/0", key: ITEM, title: "Article", since: Date.parse("2026-12-01") }];
  const options = { overrides: { connectedSources }, connectedScope: "connected" };
  api.annotations[0].data.dateAdded = "2026-12-02T10:00:00Z";
  api.state.offline = true;
  assert.equal((await run(store, api, options)).errors, 1);
  assert.equal(store.files.length, 0);
  api.state.offline = false;
  assert.equal((await run(store, api, options)).created, 1);
  api.annotations[1].data.dateAdded = "2026-12-03T10:00:00Z";
  const result = await run(store, api, { overrides: { connectedSources: [] }, connectedScope: "connected" });
  assert.equal(result.created, 0);
  assert.equal(store.files.length, 1);
});

test("first connection imports the confirmed backlog and subsequent checks sync edits and new annotations without duplicates", async () => {
  const api = apiFixture(), store = new Store();
  const options = { overrides: { connectedSources: [{ library: "users/0", key: ITEM, title: "Article", since: 0 }] } };
  api.annotations[0].data.dateAdded = "2024-12-01T10:00:00Z";
  api.annotations[1].data.dateAdded = "";
  api.annotations.splice(2, 1);
  const old = record(article, attachment, api.annotations[0]);
  const noTimestamp = record(article, attachment, api.annotations[1]);
  const initial = await run(store, api, { ...options, items: [old, noTimestamp] });
  assert.equal(initial.created, 2);
  assert.equal(initial.errors, 0);
  assert.equal((await run(store, api, { ...options, connectedScope: "connected" })).unchanged, 2);

  api.annotations[0].data.annotationComment = "Updated after connection";
  api.annotations.push(annotation(ANN3, PDF2, { dateAdded: "2026-12-14T12:00:00Z" }));
  const followup = await run(store, api, { ...options, connectedScope: "connected" });
  assert.equal(followup.created, 1);
  assert.equal(followup.updated, 1);
  assert.equal(followup.unchanged, 1);
  assert.match(store.files[0].content, /Updated after connection/u);
  assert.equal(store.files.length, 3);
});

test("periodic sync recovers a backlog if the immediate import was interrupted", async () => {
  const api = apiFixture(), store = new Store(), controller = new AbortController();
  const connectedSources = [{ library: "users/0", key: ITEM, title: "Article", since: 0 }];
  const items = [record(), record(article, attachment, annotation(ANN2)),
    record(article, attachment2, annotation(ANN3, PDF2))];
  store.afterCreate = () => controller.abort();
  await assert.rejects(run(store, api, { items, signal: controller.signal, overrides: { connectedSources } }), { name: "AbortError" });
  assert.equal(store.files.length, 1);
  store.afterCreate = undefined;
  const resumed = await run(store, api, { overrides: { connectedSources }, connectedScope: "connected" });
  assert.equal(resumed.created, 2);
  assert.equal(resumed.unchanged, 1);
  assert.equal(store.files.length, 3);
});
