import { KEY, type LibraryId, type ZoteroSource, type ZoteroAttachment, type ZoteroAnnotation } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ApiItem {
  key: string;
  data: Record<string, unknown>;
  type: string;
}

export function asItem(value: unknown): ApiItem {
  if (!isRecord(value) || typeof value.key !== "string" || !KEY.test(value.key)
    || !isRecord(value.data) || typeof value.data.itemType !== "string" || !value.data.itemType
    || (value.data.key !== undefined && value.data.key !== value.key)) {
    throw new Error("Zotero returned an incomplete item.");
  }
  return { key: value.key, data: value.data, type: value.data.itemType };
}

export function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isDeleted(item: ApiItem): boolean {
  return item.data.deleted === 1 || item.data.deleted === true;
}

export function isSource(item: ApiItem): boolean {
  return !["attachment", "note", "annotation"].includes(item.type) && !isDeleted(item);
}

function formatCreator(creator: Record<string, unknown>): string {
  return readText(creator.name) || [readText(creator.firstName), readText(creator.lastName)].filter(Boolean).join(" ");
}

export function normalizeSource(item: ApiItem, library: LibraryId): ZoteroSource {
  const field = (name: string) => readText(item.data[name]);
  const creators = Array.isArray(item.data.creators) ? item.data.creators.filter(isRecord) : [];
  const authorRoles = new Set(["author", "presenter", "programmer", "inventor", "artist", "director", "composer", "cartographer", "podcaster", "interviewee"]);
  const date = field("date");
  const year = date.match(/\b[1-9]\d{3}\b/u)?.[0];
  const fields: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(item.data)) {
    if (typeof value === "string" && value.trim() && !["key", "itemType"].includes(key)) fields[key] = value.trim();
  }
  for (const role of new Set(creators.map(creator => readText(creator.creatorType)))) {
    if (!role) continue;
    const names = creators.filter(creator => creator.creatorType === role).map(formatCreator).filter(Boolean);
    if (names.length) fields["creators." + role] = names.join("; ");
  }
  return {
    library, key: item.key, type: item.type, title: field("title"),
    authors: creators.filter(creator => authorRoles.has(readText(creator.creatorType))).map(formatCreator).filter(Boolean),
    date, year: year ? Number(year) : null,
    publication: field("publicationTitle") || field("bookTitle") || field("proceedingsTitle")
      || field("encyclopediaTitle") || field("dictionaryTitle") || field("websiteTitle")
      || field("repository") || field("seriesTitle"),
    publisher: field("publisher") || field("institution") || field("university") || field("company"),
    volume: field("volume"), issue: field("issue"), doi: field("DOI"), isbn: field("ISBN"),
    citekey: field("citationKey") || field("citekey")
      || field("extra").match(/^Citation Key:[ \t]*(\S[^\r\n]*)$/imu)?.[1]?.trim() || "",
    fields
  };
}

export function isPdf(item: ApiItem): boolean {
  const contentType = readText(item.data.contentType).toLowerCase();
  return item.type === "attachment" && !isDeleted(item)
    && (contentType === "application/pdf"
      || (!contentType || contentType === "application/octet-stream") && /\.pdf$/iu.test(readText(item.data.filename) || readText(item.data.path)));
}

export function normalizeAttachment(item: ApiItem): ZoteroAttachment {
  const filename = readText(item.data.filename);
  return { key: item.key, title: readText(item.data.title) || filename || "PDF", filename };
}

export function normalizeAnnotation(item: ApiItem): ZoteroAnnotation {
  const field = (name: string) => readText(item.data[name]);
  const type = field("annotationType");
  if (!type) throw new Error("Zotero returned an annotation without a type.");
  let pageIndex: number | null = null;
  try {
    const raw: unknown = item.data.annotationPosition;
    const position: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (isRecord(position) && typeof position.pageIndex === "number"
      && Number.isSafeInteger(position.pageIndex) && position.pageIndex >= 0) pageIndex = position.pageIndex;
  } catch {
    // An annotation key can open the reader even when its physical page index is absent.
  }
  const rawTags = item.data.tags;
  if (rawTags !== undefined && (!Array.isArray(rawTags) || rawTags.some(tag => !isRecord(tag) || typeof tag.tag !== "string"))) {
    throw new Error("Zotero returned malformed annotation tags.");
  }
  const tags = Array.isArray(rawTags) ? rawTags.filter(isRecord).map(tag => readText(tag.tag)).filter(Boolean) : [];
  return {
    key: item.key, type, text: field("annotationText"), comment: field("annotationComment"),
    color: field("annotationColor"), page: field("annotationPageLabel"), pageIndex,
    tags: [...new Set(tags)].sort(), created: field("dateAdded"), modified: field("dateModified"),
    sortIndex: field("annotationSortIndex")
  };
}
