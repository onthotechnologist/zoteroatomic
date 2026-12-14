import { checkAtomic, NoteConflict, noteIdentity, readProperties, SOURCE_TYPE } from "./atomic-note";
import { identityKey, isLibraryId, KEY, sourceKey, type Identity } from "../zotero/types";

export interface NoteFile { path: string }
export interface NoteStore<F extends NoteFile> {
  list(): F[];
  read(file: F): Promise<string>;
  process(file: F, callback: (content: string) => string): Promise<unknown>;
  exists(path: string): boolean;
  create(path: string, content: string): Promise<F>;
}

export interface IndexedAtomic<F> {
  file: F;
  identity: Identity;
  item: string | null;
}

export interface NoteIndex<F> {
  atomic: Map<string, IndexedAtomic<F>[]>;
  sources: Map<string, F[]>;
  issues: { path: string; kind: "read" | "identity" | "block" }[];
}

function add<T>(map: Map<string, T[]>, id: string, value: T): void {
  const values = map.get(id);
  if (values) values.push(value);
  else map.set(id, [value]);
}

export async function indexNotes<F extends NoteFile>(
  store: NoteStore<F>, signal?: AbortSignal, checkBlocks = false
): Promise<NoteIndex<F>> {
  const index: NoteIndex<F> = { atomic: new Map(), sources: new Map(), issues: [] };
  const files = store.list();
  for (let start = 0; start < files.length; start += 12) {
    signal?.throwIfAborted();
    await Promise.all(files.slice(start, start + 12).map(async file => {
      let content: string;
      try {
        content = await store.read(file);
      } catch {
        index.issues.push({ path: file.path, kind: "read" });
        return;
      }
      if (!content.includes("zotero_library_id") && !content.includes("<!-- zotero-atomic:")) return;
      let properties: Record<string, unknown> | null;
      try {
        properties = readProperties(content);
      } catch {
        index.issues.push({ path: file.path, kind: "identity" });
        return;
      }
      if (!properties) {
        index.issues.push({ path: file.path, kind: "identity" });
        return;
      }
      const identity = noteIdentity(properties);
      const item = typeof properties.zotero_item_key === "string" && KEY.test(properties.zotero_item_key)
        ? properties.zotero_item_key : null;
      if (identity) {
        add(index.atomic, identityKey(identity), { file, identity, item });
        if (checkBlocks) {
          try {
            checkAtomic(content);
          } catch {
            index.issues.push({ path: file.path, kind: "block" });
          }
        }
      } else if (properties.type === SOURCE_TYPE && isLibraryId(properties.zotero_library_id) && item) {
        add(index.sources, sourceKey(properties.zotero_library_id, item), file);
      } else {
        index.issues.push({ path: file.path, kind: "identity" });
      }
    }));
  }
  return index;
}

class NoChange extends Error {}

export async function processIfChanged<F extends NoteFile>(
  store: NoteStore<F>, file: F, edit: (content: string) => string | null
): Promise<boolean> {
  if (edit(await store.read(file)) === null) return false;
  try {
    await store.process(file, content => {
      const updated = edit(content);
      if (updated === null) throw new NoChange();
      return updated;
    });
    return true;
  } catch (error) {
    if (error instanceof NoChange) return false;
    throw error;
  }
}

export function assertIdentity(content: string, expected: string): void {
  const properties = readProperties(content);
  const identity = properties && noteIdentity(properties);
  if (!identity || identityKey(identity) !== expected) {
    throw new NoteConflict("Note identity changed during synchronization.");
  }
}

export function assertSourceIdentity(content: string, expected: string): void {
  const props = readProperties(content);
  if (!props || props.type !== SOURCE_TYPE || !isLibraryId(props.zotero_library_id)
    || typeof props.zotero_item_key !== "string" || sourceKey(props.zotero_library_id, props.zotero_item_key) !== expected) {
    throw new NoteConflict("Source note identity changed during synchronization.");
  }
}
