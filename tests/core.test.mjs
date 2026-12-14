import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FILTERS, DEFAULT_SETTINGS, folderPath } from "../src/settings.ts";
import { asItem, isSource, normalizeSource } from "../src/zotero/normalize.ts";
import { identityFor, identityKey, zoteroLinks } from "../src/zotero/types.ts";
import { annotationName, availablePath, recordId, sanitizeNoteName } from "../src/notes/names.ts";
import { BEGIN, END, checkAtomic, NoteConflict, markDeleted, readProperties, refreshAtomic, renderAtomic } from "../src/notes/atomic-note.ts";
import { renderTemplate } from "../src/templates/renderer.ts";
import { matches, supported } from "../src/sync/filters.ts";
import { ANN, ANN2, article, attachment, book, chapter, note, other, record, annotation, STAMP } from "./fixtures.mjs";

test("normalizes open-ended Zotero item types and different bibliographic fields", () => {
  for (const data of [article, book, chapter, other]) assert.equal(isSource(asItem(data)), true);
  for (const data of [note, attachment, annotation()]) assert.equal(isSource(asItem(data)), false);
  const a = normalizeSource(asItem(article), "users/0");
  assert.deepEqual(a.authors, ["Jo Rivera", "Лаборатория"]);
  assert.equal(a.publication, "Journal of Practice");
  assert.equal(a.year, 2025);
  assert.equal(a.doi, "10.0000/example");
  assert.equal(normalizeSource(asItem(book), "users/0").publisher, "Press");
  assert.equal(normalizeSource(asItem(book), "users/0").isbn, "978-23-456");
  assert.equal(normalizeSource(asItem(chapter), "users/0").publication, "Collected Essays");
  assert.equal(normalizeSource(asItem(other), "users/0").year, null);
  const extra = structuredClone(article);
  extra.data.extra = "Other: value\nCitation Key: Rivera2025\n";
  assert.equal(normalizeSource(asItem(extra), "users/0").citekey, "Rivera2025");
});

test("YAML round trips arbitrary strings and preserves frontmatter semantics and exact user body", () => {
  const raw = structuredClone(article);
  raw.data.title = '😀 "citation": heading\nsecond\n---';
  const first = record(raw);
  const text = renderAtomic(first, DEFAULT_SETTINGS.atomicTemplate, STAMP)
    .replace("title: Research idea", 'title: "My title: keep it"')
    .replace("tags: []", "tags: [mine, one]   # preserve spacing\nextra: {nested: value}")
    .replace("status: inbox", "status: reviewed")
    .replace("## Notes", '## Notes\n\n[[Own link]]\n\n  My text\n');
  const props = readProperties(text);
  assert.equal(props.source_title, raw.data.title);
  assert.equal(props.page, "xiv");
  const changed = refreshAtomic(text, record(raw, attachment, annotation(ANN, undefined, { annotationComment: 'new: comment' })), "2027-01-01");
  const updated = readProperties(changed);
  assert.equal(updated.title, "My title: keep it");
  assert.deepEqual(updated.tags, ["mine", "one"]);
  assert.ok(changed.includes("tags: [mine, one]   # preserve spacing\nextra: {nested: value}"));
  assert.deepEqual(updated.extra, { nested: "value" });
  assert.equal(updated.status, "reviewed");
  assert.equal(updated.imported_at, STAMP);
  assert.equal(updated.last_synced_at, "2027-01-01");
  assert.equal(text.split(END)[1], changed.split(END)[1]);
});

test("stable filenames with Unicode, unsafe paths, custom naming and collision suffixes", () => {
  assert.equal(annotationName(record(), DEFAULT_SETTINGS, STAMP), "Research idea");
  assert.equal(annotationName(record(article, attachment, annotation(ANN, undefined, { annotationComment: "" })), DEFAULT_SETTINGS, STAMP), "Quotation");
  assert.equal(annotationName(record(), { ...DEFAULT_SETTINGS, naming: "custom", customName: "{{source.year}} / {{annotation.page}}" }, STAMP), "2025 xiv");
  assert.equal(sanitizeNoteName("CON", "backup"), "CON (note)");
  assert.equal(sanitizeNoteName("../naïve:\\⭐?", "backup"), "naïve ⭐");
  const long = sanitizeNoteName("😀".repeat(90), "backup");
  assert.equal(Buffer.byteLength(long), 160);
  assert.equal([...long].length, 40);
  const id = recordId(record());
  assert.equal(availablePath("", "name", id, () => false), "name.md");
  const first = availablePath("Research", "name", id, value => value === "Research/name.md");
  assert.match(first, /^Research\/name — [0-9a-f]{8}\.md$/u);
  const next = availablePath("Research", "name", id, value => ["Research/name.md", first].includes(value));
  assert.equal(next, first.replace(".md", "-2.md"));
  assert.throws(() => folderPath("Research/../../outside"));
  assert.throws(() => folderPath("/Users/name"));
  assert.equal(folderPath("/"), "");
});

test("renders validated non-executable templates and displays imported Markdown-like text literally", () => {
  assert.equal(renderTemplate("{{ source.title }}", new Map([["source.title", "{{annotation.text}}"]]), value => value), "{{annotation.text}}");
  assert.throws(() => renderTemplate("{{ source.typo }}", new Map(), value => value), /Unknown/);
  const injected = record(article, attachment, annotation(ANN, undefined, {
    annotationText: [BEGIN, '![pixel](https://external.test/a.png)', '```dataviewjs', 'app.vault', '```', '<script>code</script>'].join("\n")
  }));
  const text = renderAtomic(injected, DEFAULT_SETTINGS.atomicTemplate, STAMP);
  assert.equal(text.split(BEGIN).length, 2);
  assert.doesNotMatch(text, /!\[pixel\]|<script>|```dataviewjs/u);
  assert.match(text, /&lt;script&gt;/u);
  checkAtomic(text);
  assert.throws(() => renderAtomic(record(), "## Notes", STAMP), NoteConflict);
  assert.throws(() => renderAtomic(record(), "{{annotation.managed_block}}\n{{annotation.managed_block}}", STAMP), NoteConflict);
});

test("group and personal Zotero links use annotation key and physical page, identity includes library and PDF", () => {
  const personal = record();
  const group = record(article, attachment, annotation(), "groups/42");
  assert.equal(zoteroLinks(personal).annotation, "zotero://open-pdf/library/items/ATTACH01?page=3&annotation=ANNOTE01");
  assert.equal(zoteroLinks(group).item, "zotero://select/groups/42/items/SOURCE01");
  assert.equal(zoteroLinks(group).annotation, "zotero://open-pdf/groups/42/items/ATTACH01?page=3&annotation=ANNOTE01");
  const unknownPage = record(article, attachment, annotation(ANN, undefined, { annotationPosition: "malformed" }));
  assert.equal(zoteroLinks(unknownPage).annotation, "zotero://open-pdf/library/items/ATTACH01?annotation=ANNOTE01");
  assert.notEqual(recordId(personal), recordId(group));
  assert.equal(identityKey(identityFor(group)), "groups/42:ATTACH01:ANNOTE01");
  assert.notEqual(recordId(personal), recordId(record(article, attachment, annotation(ANN2))));
});

test("filters use OR within dimensions, AND across dimensions, and support notes without highlights", () => {
  const high = record().annotation;
  const comment = record(article, attachment, annotation(ANN, undefined, {
    annotationType: "note", annotationText: "", annotationColor: "#ffd400"
  })).annotation;
  const filters = { mode: "selective", colors: ["#A28AE5"], tags: ["atomic", "other"], types: ["highlight"], commented: true };
  assert.equal(matches(high, filters, DEFAULT_SETTINGS.annotationTypes), true);
  assert.equal(matches(comment, filters, DEFAULT_SETTINGS.annotationTypes), false);
  assert.equal(matches(comment, DEFAULT_FILTERS, DEFAULT_SETTINGS.annotationTypes), true);
  assert.equal(matches(comment, DEFAULT_FILTERS, ["highlight"]), false);
  assert.equal(supported({ ...high, text: "", comment: "" }), false);
  assert.equal(supported({ ...high, type: "image" }), false);
});

test("checksums catch damaged or edited blocks and identical sync skips writes", () => {
  const base = record();
  const text = renderAtomic(base, DEFAULT_SETTINGS.atomicTemplate, STAMP);
  assert.equal(refreshAtomic(text, base, "2027-01-01"), null);
  assert.throws(() => refreshAtomic(text.replace(BEGIN, ""), base, STAMP), NoteConflict);
  assert.throws(() => markDeleted(text.replace("Research idea\n\n" + END, "My edit\n\n" + END), STAMP), NoteConflict);
  const crlf = text.replace(/\n/gu, "\r\n");
  assert.equal(refreshAtomic(crlf, base, STAMP), null);
  const updated = markDeleted(crlf, "2027-01-01");
  assert.equal(readProperties(updated).source_deleted, true);
  assert.equal(updated.split(END)[1], crlf.split(END)[1]);
});
