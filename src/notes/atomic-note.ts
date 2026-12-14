import { createHash } from "node:crypto";
import { isMap, isScalar, parseDocument, stringify } from "yaml";
import { isRecord } from "../zotero/normalize";
import { isLibraryId, KEY, zoteroLinks, type AnnotationRecord, type Identity, type ZoteroSource } from "../zotero/types";
import { noteTitle } from "./names";
import { MANAGED_TOKEN, plainMarkdown, renderTemplate, templateVariables } from "../templates/renderer";

export const BEGIN = "<!-- zotero-atomic:begin -->";
export const END = "<!-- zotero-atomic:end -->";
export const SOURCE_TYPE = "zotero-source";

export class NoteConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoteConflict";
  }
}

const FRONTMATTER = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(^---[ \t]*(?:\r?\n|$))/mu;

function noteParts(content: string) {
  const match = FRONTMATTER.exec(content);
  if (!match || match.index !== 0) return null;
  const [whole, opening, yaml, closing] = match;
  const document = parseDocument(yaml ?? "");
  if (document.errors.length || !isMap(document.contents)) throw new NoteConflict("Invalid or ambiguous YAML frontmatter.");
  const value: unknown = document.toJS({ maxAliasCount: 30 });
  if (!isRecord(value)) throw new NoteConflict("Invalid YAML properties.");
  return { document, yaml: yaml ?? "", value, opening: opening ?? "", closing: closing ?? "", body: content.slice(whole.length) };
}

export function readProperties(content: string): Record<string, unknown> | null {
  return noteParts(content)?.value ?? null;
}

export function noteIdentity(properties: Record<string, unknown>): Identity | null {
  const { zotero_library_id: library, zotero_attachment_key: attachment, annotation_key: annotation } = properties;
  if (!isLibraryId(library) || typeof attachment !== "string" || !KEY.test(attachment)
    || typeof annotation !== "string" || !KEY.test(annotation)) return null;
  return { library, attachment, annotation };
}

function bibliography(source: ZoteroSource) {
  return {
    source_title: source.title, authors: source.authors, year: source.year, date: source.date || null, item_type: source.type,
    publication: source.publication, publisher: source.publisher, volume: source.volume, issue: source.issue, doi: source.doi,
    isbn: source.isbn, citekey: source.citekey, zotero_library_id: source.library, zotero_item_key: source.key
  };
}

function managedProperties(record: AnnotationRecord, block: string, sourceLink: string | undefined) {
  const { source, annotation, attachment } = record;
  const links = zoteroLinks(record);
  return {
    ...bibliography(source), page: annotation.page, zotero_attachment_key: attachment.key,
    annotation_key: annotation.key, zotero_item_url: links.item, zotero_annotation_url: links.annotation,
    annotation_type: annotation.type, color: annotation.color, zotero_tags: annotation.tags,
    annotation_created: annotation.created, annotation_modified: annotation.modified, source_deleted: false,
    zotero_block_hash: blockHash(block), ...(sourceLink === undefined ? {} : { source: sourceLink })
  };
}

function blockHash(block: string): string {
  return createHash("sha256").update(block.replace(/\r\n/gu, "\n")).digest("hex");
}

function quote(text: string): string {
  if (!text) return "";
  return plainMarkdown(text).replace(/\r\n?/gu, "\n").split("\n").map(line => line ? "> " + line : ">").join("\n");
}

export function managedBlock(record: AnnotationRecord): string {
  return [BEGIN, "", "## Highlight", "", quote(record.annotation.text), "", "## Zotero comment", "",
    quote(record.annotation.comment), "", END].join("\n");
}

function findBlock(body: string): { start: number; end: number; text: string } {
  const markers = /^<!-- zotero-atomic:(begin|end) -->[ \t]*(?=\r?$)/gmu;
  const matches = [...body.matchAll(markers)];
  const first = matches[0], last = matches[1];
  if (matches.length !== 2 || !first || !last || first[1] !== "begin" || last[1] !== "end") {
    throw new NoteConflict("Managed block markers are missing, duplicated or out of order. See the README recovery steps.");
  }
  const start = first.index;
  const end = last.index + last[0].length;
  return { start, end, text: body.slice(start, end) };
}

function atomicParts(content: string) {
  const parts = noteParts(content);
  if (!parts) throw new NoteConflict("Atomic note frontmatter is missing.");
  const block = findBlock(parts.body);
  const storedHash = parts.value.zotero_block_hash;
  if (storedHash !== undefined && storedHash !== blockHash(block.text)) {
    throw new NoteConflict("Managed block was edited. Copy your edits outside the block before restoring it.");
  }
  return { ...parts, block };
}

export function checkAtomic(content: string): void {
  atomicParts(content);
}

function markdownBody(template: string, variables: Map<string, string>, block?: string): string {
  if (/^\uFEFF?---[ \t]*(?:\r?\n|$)/u.test(template)) {
    throw new Error("Templates contain Markdown body only. Zotero Atomic adds YAML properties.");
  }
  if (block !== undefined) variables.set("annotation.managed_block", block);
  const body = renderTemplate(template, variables, (value, name) =>
    name === "annotation.managed_block" ? value : plainMarkdown(value).replace(/[\r\n]+/gu, " "));
  if (block !== undefined && findBlock(body).text.replace(/\r\n/gu, "\n") !== block) {
    throw new Error(`Place one ${MANAGED_TOKEN} token on its own line.`);
  }
  return body.endsWith("\n") ? body : body + "\n";
}

function newNote(properties: Record<string, unknown>, body: string): string {
  return "---\n" + stringify(properties, { lineWidth: 0 }) + "---\n\n" + body;
}

export function renderAtomic(record: AnnotationRecord, template: string, date: string, sourceLink?: string): string {
  const title = noteTitle(record);
  const block = managedBlock(record);
  const body = markdownBody(template, templateVariables(record.source, title, date, record), block);
  return newNote({
    type: "annotation", title, ...managedProperties(record, block, sourceLink),
    tags: [], imported_at: date, last_synced_at: date, status: "inbox"
  }, body);
}

function sourceProperties(source: ZoteroSource) {
  return {
    ...bibliography(source),
    zotero_item_url: templateVariables(source, "", "").get("source.url") ?? "",
    zotero_fields: Object.entries(source.fields).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}: ${value}`)
  };
}

export function renderSource(source: ZoteroSource, template: string, date: string): string {
  const title = source.title || source.key;
  return newNote({ type: SOURCE_TYPE, title, ...sourceProperties(source), tags: [], imported_at: date, last_synced_at: date },
    markdownBody(template, templateVariables(source, title, date)));
}

function update(
  parts: NonNullable<ReturnType<typeof noteParts>>, values: Record<string, unknown>, body: string, date: string
): string | null {
  const changes = Object.entries(values).filter(([key, value]) => JSON.stringify(parts.value[key]) !== JSON.stringify(value));
  if (!changes.length && body === parts.body) return null;
  changes.push(["last_synced_at", date]);
  const eol = parts.opening.endsWith("\r\n") ? "\r\n" : "\n";
  const map = parts.document.contents;
  if (!isMap(map) || map.flow) throw new NoteConflict("Use block-style YAML properties before synchronizing.");
  const pairs = new Map(map.items.flatMap(pair => isScalar(pair.key) && typeof pair.key.value === "string"
    ? [[pair.key.value, pair] as const] : []));
  const edits: { start: number; end: number; text: string }[] = [];
  const appended: string[] = [];
  for (const [key, value] of changes) {
    const serialized = stringify(value, { collectionStyle: "flow", defaultStringType: "QUOTE_DOUBLE", lineWidth: 0 }).trimEnd();
    const pair = pairs.get(key);
    if (!pair) {
      appended.push(key + ": " + serialized + eol);
      continue;
    }
    const keyEnd = isScalar(pair.key) ? pair.key.range?.[1] : undefined;
    const valueEnd = pair.value && typeof pair.value === "object" && "range" in pair.value && Array.isArray(pair.value.range)
      ? pair.value.range[1] as unknown : undefined;
    if (keyEnd === undefined || typeof valueEnd !== "number" || !/^[ \t]*:/u.test(parts.yaml.slice(keyEnd, valueEnd + 1))) {
      throw new NoteConflict("A managed property uses an unsupported YAML layout.");
    }
    const previous = parts.yaml.slice(keyEnd, valueEnd);
    const suffix = previous.endsWith("\n") ? eol : parts.yaml[valueEnd] === "#" ? " " : "";
    edits.push({ start: keyEnd, end: valueEnd, text: ": " + serialized + suffix });
  }
  let yaml = parts.yaml;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    yaml = yaml.slice(0, edit.start) + edit.text + yaml.slice(edit.end);
  }
  const indent = /^[ \t]*/u.exec(yaml)?.[0] ?? "";
  yaml += appended.map(line => indent + line).join("");
  const content = parts.opening + yaml + parts.closing + body;
  const verified = noteParts(content);
  const expected = { ...parts.value, ...Object.fromEntries(changes) };
  if (!verified || Object.keys(verified.value).length !== Object.keys(expected).length
    || Object.entries(expected).some(([key, value]) => JSON.stringify(verified.value[key]) !== JSON.stringify(value))) {
    throw new NoteConflict("A managed YAML value shares formatting or references with another property. The note was left untouched.");
  }
  return content;
}

export function refreshAtomic(content: string, record: AnnotationRecord, date: string, sourceLink?: string): string | null {
  const parts = atomicParts(content);
  const block = managedBlock(record);
  const text = block.replace(/\n/gu, parts.block.text.includes("\r\n") ? "\r\n" : "\n");
  const body = parts.body.slice(0, parts.block.start) + text + parts.body.slice(parts.block.end);
  return update(parts, managedProperties(record, block, sourceLink), body, date);
}

export function markDeleted(content: string, date: string): string | null {
  const parts = atomicParts(content);
  return update(parts, { source_deleted: true }, parts.body, date);
}

export function refreshSource(content: string, source: ZoteroSource, date: string): string | null {
  const parts = noteParts(content);
  if (!parts) throw new NoteConflict("Source note frontmatter is missing.");
  return update(parts, sourceProperties(source), parts.body, date);
}
