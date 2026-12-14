import { ANNOTATION_TYPES, type Filters } from "../settings";
import type { ZoteroAnnotation } from "../zotero/types";

export function supported(annotation: ZoteroAnnotation): boolean {
  return ANNOTATION_TYPES.some(type => type === annotation.type) && Boolean(annotation.text || annotation.comment);
}

export function matches(annotation: ZoteroAnnotation, filters: Filters, types: readonly string[]): boolean {
  if (!supported(annotation) || !types.includes(annotation.type)) return false;
  if (filters.mode === "all") return true;
  return (!filters.colors.length || filters.colors.some(color => color.toLowerCase() === annotation.color.toLowerCase()))
    && (!filters.tags.length || filters.tags.some(tag => annotation.tags.includes(tag)))
    && (!filters.types.length || filters.types.includes(annotation.type))
    && (!filters.commented || Boolean(annotation.comment));
}
