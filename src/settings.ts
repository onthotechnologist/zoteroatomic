import type { LibraryId } from "./zotero/types";

export type Naming = "comment-first" | "highlight" | "comment" | "citation" | "id" | "custom";

export interface Filters {
  mode: "all" | "selective";
  colors: string[];
  tags: string[];
  types: string[];
  commented: boolean;
}

export const ANNOTATION_TYPES = ["highlight", "underline", "note", "text"] as const;
export const DEFAULT_FILTERS: Filters = { mode: "all", colors: [], tags: [], types: [], commented: false };

export interface ConnectedSource {
  library: LibraryId;
  key: string;
  title: string;
  since: number; // Zero includes the publication’s annotation history.
}

export interface Settings {
  atomicFolder: string;
  sourceFolder: string;
  templateFolder: string;
  sourceNotes: boolean;
  naming: Naming;
  customName: string;
  filters: Filters;
  annotationTypes: string[];
  startup: boolean;
  background: boolean;
  connectedSources: ConnectedSource[];
  interval: number;
  notices: boolean;
  debug: boolean;
  atomicTemplate: string;
  sourceTemplate: string;
  atomicTemplateFile: string;
  sourceTemplateFile: string;
}

export const DEFAULT_ATOMIC_TEMPLATE = "{{annotation.managed_block}}\n\n## Notes\n\n## Connections\n";
export const DEFAULT_SOURCE_TEMPLATE = "## Notes\n";

export const DEFAULT_SETTINGS: Settings = {
  atomicFolder: "Research/Atomic Notes", sourceFolder: "Research/Sources", templateFolder: "Research/Templates",
  sourceNotes: false, naming: "comment-first", customName: "{{source.author}} {{source.year}} p {{annotation.page}}",
  filters: DEFAULT_FILTERS, annotationTypes: [...ANNOTATION_TYPES], startup: false, background: false,
  connectedSources: [], interval: 15, notices: true, debug: false, atomicTemplate: DEFAULT_ATOMIC_TEMPLATE, sourceTemplate: DEFAULT_SOURCE_TEMPLATE,
  atomicTemplateFile: "", sourceTemplateFile: ""
};

export function folderPath(input: string): string {
  const clean = input.trim();
  if (clean === "" || clean === "/") return "";
  const parts = clean.replace(/\/+$/u, "").split("/");
  if (parts.some(part => !part.length || /^[. ]/u.test(part) || /[. ]$/u.test(part)
    // eslint-disable-next-line no-control-regex -- Reject control characters in paths.
    || /[\\:*?"<>|\u0000-\u001f]/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(part))) {
    throw new Error("Enter a vault-relative folder path, such as Research/Atomic Notes.");
  }
  return parts.join("/");
}

export function listValue(input: string): string[] {
  return [...new Set(input.split(",").map(value => value.trim()).filter(Boolean))];
}
