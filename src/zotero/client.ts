import { request } from "node:http";
import {
  asItem, isDeleted, isPdf, isRecord, isSource, normalizeAnnotation, normalizeAttachment,
  normalizeSource, readText, type ApiItem
} from "./normalize";
import type { Collection, Library, LibraryId, ZoteroAnnotation, ZoteroAttachment, ZoteroSource } from "./types";

export interface HttpResponse {
  status: number;
  headers: Record<string, string | undefined>;
  text: string;
}

export type Transport = (url: string, signal?: AbortSignal) => Promise<HttpResponse>;
const BASE = "http://localhost:23119/api/";
const PAGE_SIZE = 100;

export class ZoteroError extends Error {
  constructor(public readonly code: "offline" | "disabled" | "http" | "partial", message: string) {
    super(message);
    this.name = "ZoteroError";
  }
}

function requestWithNodeHttp(url: string, signal?: AbortSignal): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "GET",
      headers: { "Zotero-API-Version": "3", Accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000)
    }, response => {
      response.setEncoding("utf8");
      let text = "";
      response.on("data", (chunk: string) => {
        text += chunk;
        if (text.length > 32_000_000) req.destroy(new Error("Response too large"));
      });
      response.on("error", reject);
      response.on("end", () => {
        if (!response.complete) {
          reject(new ZoteroError("partial", "Zotero returned an incomplete HTTP response."));
          return;
        }
        const headers = Object.fromEntries(Object.entries(response.headers)
          .map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : value]));
        resolve({ status: response.statusCode ?? 0, headers, text });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function partial(): never {
  throw new ZoteroError("partial", "Zotero returned incomplete or inconsistent data. Try again after the library settles.");
}

function parse(response: HttpResponse): unknown {
  try {
    return JSON.parse(response.text) as unknown;
  } catch {
    return partial();
  }
}

interface Page {
  rows: unknown[];
  next: number | null;
  total: number | null;
  version: string | undefined;
  server: string | undefined;
}

export class ZoteroClient {
  constructor(private readonly transport: Transport = requestWithNodeHttp, private readonly signal?: AbortSignal) {}

  private async get(path: string, params = new URLSearchParams(), allowMissing = false): Promise<HttpResponse> {
    this.signal?.throwIfAborted();
    const url = new URL(BASE + path);
    url.search = params.toString();
    let response: HttpResponse;
    try {
      response = await this.transport(url.href, this.signal);
    } catch (error) {
      this.signal?.throwIfAborted();
      if (error instanceof ZoteroError) throw error;
      throw new ZoteroError("offline", "Zotero is unreachable or timed out. Start Zotero and try again.");
    }
    if (response.status === 403) throw new ZoteroError("disabled", "Enable the local API in Zotero → Settings → Advanced.");
    if (response.status !== 200 && !(allowMissing && response.status === 404)) {
      throw new ZoteroError("http", `Zotero API returned HTTP ${response.status}.`);
    }
    return response;
  }

  private async page(path: string, query: Record<string, string>, start = 0, limit = PAGE_SIZE): Promise<Page> {
    const response = await this.get(path, new URLSearchParams({ ...query, start: String(start), limit: String(limit) }));
    const rows = parse(response);
    if (!Array.isArray(rows) || rows.length > limit) return partial();
    const totalHeader = response.headers["total-results"];
    const total = totalHeader === undefined ? null : Number(totalHeader);
    const linkNext = /;\s*rel="?next"?(?:[,;\s]|$)/u.test(response.headers.link ?? "");
    const end = start + rows.length;
    if (total !== null && (!/^\d+$/u.test(totalHeader ?? "") || !Number.isSafeInteger(total)
      || (end > total && rows.length > 0) || (start < total && rows.length !== Math.min(limit, total - start))
      || (linkNext && end >= total))) return partial();
    const hasMore = total === null ? linkNext || rows.length === limit : end < total;
    if (hasMore && rows.length === 0) return partial();
    return {
      rows, next: hasMore ? end : null, total, version: response.headers["last-modified-version"],
      server: response.headers["zotero-server-id"]
    };
  }

  private async all<T>(
    path: string, query: Record<string, string>, transform: (value: unknown) => T, key: (value: T) => string
  ): Promise<{ rows: T[]; complete: boolean }> {
    const rows: T[] = [];
    const seen = new Set<string>();
    let cursor: number | null = 0;
    let first: Page | undefined;
    while (cursor !== null) {
      const page = await this.page(path, query, cursor);
      first ??= page;
      if (first.total !== page.total || first.version !== page.version || first.server !== page.server) return partial();
      for (const raw of page.rows) {
        const row = transform(raw);
        const id = key(row);
        if (seen.has(id)) return partial();
        seen.add(id);
        rows.push(row);
      }
      cursor = page.next;
    }
    return { rows, complete: first?.total !== null && first?.total === rows.length };
  }

  async testConnection(library: LibraryId = "users/0"): Promise<void> {
    const page = await this.page(library + "/items/top", {}, 0, 1);
    page.rows.forEach(asItem);
  }

  async libraries(): Promise<Library[]> {
    const personal = await this.page("users/0/items/top", {}, 0, 1);
    const sample = personal.rows[0];
    const userId = isRecord(sample) && isRecord(sample.library) && sample.library.type === "user" ? sample.library.id : 0;
    const id = typeof userId === "number" && Number.isSafeInteger(userId) && userId > 0 ? userId : 0;
    const { rows } = await this.all("users/0/groups", {}, raw => {
      if (!isRecord(raw) || !isRecord(raw.data)) return partial();
      const id = raw.id ?? raw.data.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return partial();
      return { id: `groups/${id}` as const, name: readText(raw.data.name) || `Group ${id}` };
    }, library => library.id);
    return [{ id: `users/${id}`, name: "My Library" }, ...rows];
  }

  async collections(library: LibraryId): Promise<Collection[]> {
    const { rows } = await this.all(library + "/collections", {}, raw => {
      if (!isRecord(raw) || !isRecord(raw.data) || typeof raw.key !== "string" || !/^[A-Z0-9]{8}$/u.test(raw.key)) return partial();
      return { key: raw.key, name: readText(raw.data.name), parent: readText(raw.data.parentCollection) };
    }, collection => collection.key);
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  async sources(library: LibraryId, collection: string, search: string, start = 0):
  Promise<{ rows: ZoteroSource[]; next: number | null }> {
    const scope = collection ? `/collections/${encodeURIComponent(collection)}` : "";
    const page = await this.page(library + scope + "/items/top", {
      sort: "title", direction: "asc", ...(search ? { q: search, qmode: "titleCreatorYear" } : {})
    }, start, 50);
    return { rows: page.rows.map(asItem).filter(isSource).map(item => normalizeSource(item, library)), next: page.next };
  }

  private async item(library: LibraryId, key: string): Promise<ApiItem | null> {
    const response = await this.get(`${library}/items/${key}`, undefined, true);
    if (response.status === 404) return null;
    const item = asItem(parse(response));
    if (item.key !== key) return partial();
    return item;
  }

  async source(library: LibraryId, key: string): Promise<ZoteroSource | null> {
    const item = await this.item(library, key);
    if (!item || isDeleted(item)) return null;
    if (!isSource(item)) return partial();
    return normalizeSource(item, library);
  }

  async attachment(library: LibraryId, key: string, parent: string): Promise<ZoteroAttachment | null> {
    const item = await this.item(library, key);
    if (!item || isDeleted(item)) return null;
    if (!isPdf(item) || item.data.parentItem !== parent) return partial();
    return normalizeAttachment(item);
  }

  async attachments(source: ZoteroSource): Promise<ZoteroAttachment[]> {
    const { rows } = await this.all(`${source.library}/items/${source.key}/children`, { itemType: "attachment" }, asItem, item => item.key);
    return rows.filter(item => item.data.parentItem === source.key && isPdf(item)).map(normalizeAttachment);
  }

  async annotations(library: LibraryId, key: string): Promise<{ rows: ZoteroAnnotation[]; complete: boolean }> {
    const { rows, complete } = await this.all(`${library}/items/${key}/children`, { itemType: "annotation" }, asItem, item => item.key);
    const matching = rows.filter(item => item.type === "annotation" && item.data.parentItem === key);
    if (matching.length !== rows.length) return partial();
    return {
      rows: matching.filter(item => !isDeleted(item)).map(normalizeAnnotation)
        .sort((a, b) => a.sortIndex.localeCompare(b.sortIndex)),
      complete
    };
  }

  async annotationIsGone(library: LibraryId, key: string): Promise<boolean> {
    const item = await this.item(library, key);
    if (!item) return true;
    if (item.type !== "annotation") return partial();
    return isDeleted(item);
  }
}
