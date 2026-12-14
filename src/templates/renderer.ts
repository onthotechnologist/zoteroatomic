import type { AnnotationRecord, ZoteroSource } from "../zotero/types";
import { zoteroLinks, zoteroScope } from "../zotero/types";

export type Variables = ReadonlyMap<string, string>;
const VARIABLE = /\{\{\s*((?:source|annotation|attachment|library|note|sync)\.[a-z0-9_.]+)\s*\}\}/giu;
export const MANAGED_TOKEN = "{{annotation.managed_block}}";

export function renderTemplate(
  template: string, variables: Variables, escape: (text: string, name: string) => string
): string {
  const unknown = new Set<string>();
  const rendered = template.replace(VARIABLE, (match: string, name: string) => {
    const value = variables.get(name);
    if (value === undefined) {
      unknown.add(name);
      return match;
    }
    return escape(value, name);
  });
  if (unknown.size) throw new Error("Unknown template variables: " + [...unknown].join(", "));
  return rendered;
}

export function plainMarkdown(text: string): string {
  // eslint-disable-next-line no-control-regex -- Strip control characters from imported text.
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replace(/[&<>:]/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", ":": "&#58;" })[char] ?? char)
    .replace(/[\\`*_{}[\]()#+.!|$~=%-]/gu, "\\$&");
}

export function templateVariables(source: ZoteroSource, title: string, date: string, record?: AnnotationRecord): Map<string, string> {
  const variables = new Map<string, string>(Object.entries({
    "source.title": source.title, "source.authors": source.authors.join(", "), "source.author": source.authors[0] ?? "",
    "source.year": source.year?.toString() ?? "", "source.date": source.date, "source.type": source.type,
    "source.publication": source.publication, "source.publisher": source.publisher, "source.volume": source.volume,
    "source.issue": source.issue, "source.doi": source.doi, "source.isbn": source.isbn, "source.citekey": source.citekey,
    "source.key": source.key, "source.url": `zotero://select/${zoteroScope(source.library)}/items/${source.key}`,
    "library.id": source.library, "note.title": title,
    "sync.imported_at": date, "sync.last_synced_at": date, "sync.source_deleted": "false"
  }));
  for (const [key, value] of Object.entries(source.fields)) variables.set("source.fields." + key, value);
  if (record) {
    const { annotation, attachment } = record;
    for (const [key, value] of Object.entries({
      "attachment.key": attachment.key, "attachment.title": attachment.title, "attachment.filename": attachment.filename,
      "annotation.key": annotation.key, "annotation.type": annotation.type, "annotation.text": annotation.text,
      "annotation.comment": annotation.comment, "annotation.color": annotation.color, "annotation.tags": annotation.tags.join(", "),
      "annotation.page": annotation.page, "annotation.created": annotation.created, "annotation.modified": annotation.modified,
      "annotation.url": zoteroLinks(record).annotation
    })) variables.set(key, value);
  }
  return variables;
}
