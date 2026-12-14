export type LibraryId = `users/${number}` | `groups/${number}`;
export interface Library { id: LibraryId; name: string }
export interface Collection { key: string; name: string; parent: string }
export interface ZoteroSource {
  library: LibraryId;
  key: string;
  type: string;
  title: string;
  authors: string[];
  date: string;
  year: number | null;
  publication: string;
  publisher: string;
  volume: string;
  issue: string;
  doi: string;
  isbn: string;
  citekey: string;
  fields: Record<string, string>;
}
export interface ZoteroAttachment { key: string; title: string; filename: string }
export interface ZoteroAnnotation {
  key: string;
  type: string;
  text: string;
  comment: string;
  color: string;
  tags: string[];
  page: string;
  pageIndex: number | null;
  created: string;
  modified: string;
  sortIndex: string;
}
export interface AnnotationRecord {
  source: ZoteroSource;
  attachment: ZoteroAttachment;
  annotation: ZoteroAnnotation;
}
export interface Identity { library: LibraryId; attachment: string; annotation: string }
export const KEY = /^[A-Z0-9]{8}$/u;
export function isLibraryId(value: unknown): value is LibraryId {
  return typeof value === "string" && /^(?:users\/(?:0|[1-9]\d*)|groups\/[1-9]\d*)$/u.test(value);
}
export function identityKey(identity: Identity): string {
  return [identity.library, identity.attachment, identity.annotation].join(":");
}
export function identityFor({ source, attachment, annotation }: AnnotationRecord): Identity {
  return { library: source.library, attachment: attachment.key, annotation: annotation.key };
}
export function sourceKey(library: LibraryId, key: string): string {
  return library + ":" + key;
}
export function zoteroScope(library: LibraryId): string {
  return library.startsWith("users/") ? "library" : library;
}
export function zoteroLinks(record: AnnotationRecord): { item: string; annotation: string } {
  const { source, attachment, annotation } = record;
  const scope = zoteroScope(source.library);
  const params = new URLSearchParams();
  if (annotation.pageIndex !== null) params.set("page", String(annotation.pageIndex + 1));
  params.set("annotation", annotation.key);
  return {
    item: `zotero://select/${scope}/items/${source.key}`,
    annotation: `zotero://open-pdf/${scope}/items/${attachment.key}?${params}`
  };
}
