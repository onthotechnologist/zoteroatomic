import { createHash } from "node:crypto";
import type { Settings } from "../settings";
import { identityFor, identityKey, type AnnotationRecord } from "../zotero/types";
import { renderTemplate, templateVariables } from "../templates/renderer";

export function sanitizeNoteName(title: string, fallback: string): string {
  const sanitized = title.normalize("NFC")
    // eslint-disable-next-line no-control-regex -- Control characters are invalid in filenames.
    .replace(/[\\/:*?"<>|[\]#^\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ").trim().replace(/^[. ]+|[. ]+$/gu, "");
  const characters: string[] = [];
  let bytes = 0;
  for (const character of sanitized) {
    bytes += Buffer.byteLength(character);
    if (bytes > 160) break;
    characters.push(character);
  }
  const filename = characters.join("").replace(/[. ]+$/u, "") || fallback;
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(filename) ? filename + " (note)" : filename;
}

function firstWords(text: string): string {
  return text.trim().split(/\s+/u).slice(0, 7).join(" ");
}

export function noteTitle(record: AnnotationRecord): string {
  return firstWords(record.annotation.comment || record.annotation.text) || `Annotation ${record.annotation.key}`;
}

export function annotationName(record: AnnotationRecord, settings: Settings, date: string): string {
  const { annotation, source } = record;
  const fallback = `Annotation ${annotation.key}`;
  let name: string;
  switch (settings.naming) {
    case "highlight": name = firstWords(annotation.text); break;
    case "comment": name = firstWords(annotation.comment); break;
    case "citation":
      name = [source.authors[0], source.year, annotation.page && `p. ${annotation.page}`].filter(Boolean).join(" ");
      break;
    case "id": name = annotation.key; break;
    case "custom": name = renderTemplate(settings.customName, templateVariables(source, noteTitle(record), date, record), value => value); break;
    default: name = noteTitle(record);
  }
  return sanitizeNoteName(name, fallback);
}

export function identitySuffix(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

export function availablePath(folder: string, name: string, id: string, exists: (path: string) => boolean): string {
  const base = folder ? folder + "/" + name : name;
  let path = base + ".md";
  if (!exists(path)) return path;
  const suffix = identitySuffix(id);
  path = `${base} — ${suffix}.md`;
  let number = 2;
  while (exists(path)) path = `${base} — ${suffix}-${number++}.md`;
  return path;
}

export function recordId(record: AnnotationRecord): string {
  return identityKey(identityFor(record));
}
