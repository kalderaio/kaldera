/**
 * The charts' persistent cache: response bodies and envelope rows kept in IndexedDB, so a reload draws
 * at once and fetches only what is missing or still changing. It lives in the data worker.
 *
 * An entry is final when its data can no longer change (the window ended long enough ago); a non-final entry is
 * drawn at once and refreshed (stale-while-revalidate). Entries are evicted least recently used beyond a size cap.
 * The database is per session namespace, so another person signing in on the same browser never sees what the
 * previous one could read; signing out deletes it.
 */

export type CacheEntry = {
  key: string;
  /** Entries that answer the same question at different times (a window that grows with "now"). */
  group: string;
  final: boolean;
  savedAt: number;
  usedAt: number;
  size: number;
  bytes: ArrayBuffer;
};

export interface BlobCache {
  get(key: string): Promise<CacheEntry | undefined>;
  /** The most recently saved entry of a group. */
  latest(group: string): Promise<CacheEntry | undefined>;
  put(e: Omit<CacheEntry, "usedAt" | "size">): Promise<void>;
  clear(): Promise<void>;
}

export const DEFAULT_CACHE_BYTES = 256 * 1024 * 1024;
/** Touching an entry rewrites it; doing that at most once a minute keeps reads cheap. */
const TOUCH_AFTER_MS = 60_000;

/** An in-memory cache with the same behaviour, for tests and browsers without IndexedDB. */
export class MemoryCache implements BlobCache {
  private m = new Map<string, CacheEntry>();
  constructor(private readonly cap = DEFAULT_CACHE_BYTES) {}
  async get(key: string) {
    const e = this.m.get(key);
    if (e) e.usedAt = Date.now();
    return e;
  }
  async latest(group: string) {
    let best: CacheEntry | undefined;
    for (const e of this.m.values()) if (e.group === group && (!best || e.savedAt > best.savedAt)) best = e;
    if (best) best.usedAt = Date.now();
    return best;
  }
  async put(e: Omit<CacheEntry, "usedAt" | "size">) {
    this.m.set(e.key, { ...e, usedAt: Date.now(), size: e.bytes.byteLength });
    let total = 0;
    for (const x of this.m.values()) total += x.size;
    if (total <= this.cap) return;
    for (const x of [...this.m.values()].sort((a, b) => a.usedAt - b.usedAt)) {
      if (total <= this.cap * 0.8) break;
      this.m.delete(x.key);
      total -= x.size;
    }
  }
  async clear() {
    this.m.clear();
  }
  get size(): number {
    return this.m.size;
  }
}

const STORE = "blobs";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** IndexedDB, one database per namespace. Failures degrade to "not cached", never to an error on the chart. */
export class IdbCache implements BlobCache {
  private db: Promise<IDBDatabase | null>;
  private total = -1;
  private evicting = false;

  constructor(readonly name: string, private readonly cap = DEFAULT_CACHE_BYTES) {
    this.db = new Promise((resolve) => {
      try {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => {
          const s = open.result.createObjectStore(STORE, { keyPath: "key" });
          s.createIndex("usedAt", "usedAt");
          s.createIndex("group", ["group", "savedAt"]);
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => resolve(null);
        open.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore | null> {
    const db = await this.db;
    if (!db) return null;
    try {
      return db.transaction(STORE, mode).objectStore(STORE);
    } catch {
      return null;
    }
  }

  private touch(e: CacheEntry): void {
    if (Date.now() - e.usedAt < TOUCH_AFTER_MS) return;
    e.usedAt = Date.now();
    void this.store("readwrite").then((s) => s?.put(e));
  }

  async get(key: string): Promise<CacheEntry | undefined> {
    const s = await this.store("readonly");
    if (!s) return undefined;
    const e = (await req(s.get(key)).catch(() => undefined)) as CacheEntry | undefined;
    if (e) this.touch(e);
    return e;
  }

  async latest(group: string): Promise<CacheEntry | undefined> {
    const s = await this.store("readonly");
    if (!s) return undefined;
    const range = IDBKeyRange.bound([group, -Infinity], [group, Infinity]);
    const cur = await req(s.index("group").openCursor(range, "prev")).catch(() => null);
    const e = cur?.value as CacheEntry | undefined;
    if (e) this.touch(e);
    return e;
  }

  async put(e: Omit<CacheEntry, "usedAt" | "size">): Promise<void> {
    const s = await this.store("readwrite");
    if (!s) return;
    const entry: CacheEntry = { ...e, usedAt: Date.now(), size: e.bytes.byteLength };
    const old = (await req(s.get(e.key)).catch(() => undefined)) as CacheEntry | undefined;
    await req(s.put(entry)).catch(() => undefined);
    if (this.total < 0) await this.measure();
    else this.total += entry.size - (old?.size ?? 0);
    if (this.total > this.cap) void this.evict();
  }

  private async measure(): Promise<void> {
    const s = await this.store("readonly");
    if (!s) return;
    let total = 0;
    await new Promise<void>((resolve) => {
      const c = s.openCursor();
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) return resolve();
        total += (cur.value as CacheEntry).size;
        cur.continue();
      };
      c.onerror = () => resolve();
    });
    this.total = total;
  }

  private async evict(): Promise<void> {
    if (this.evicting) return;
    this.evicting = true;
    try {
      const s = await this.store("readwrite");
      if (!s) return;
      await new Promise<void>((resolve) => {
        const c = s.index("usedAt").openCursor();
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur || this.total <= this.cap * 0.8) return resolve();
          this.total -= (cur.value as CacheEntry).size;
          cur.delete();
          cur.continue();
        };
        c.onerror = () => resolve();
      });
    } finally {
      this.evicting = false;
    }
  }

  async clear(): Promise<void> {
    const s = await this.store("readwrite");
    if (s) await req(s.clear()).catch(() => undefined);
    this.total = 0;
  }
}

/** Deletes every chart cache database of this origin (on sign-out). */
export async function deleteAllCaches(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const list = typeof indexedDB.databases === "function" ? await indexedDB.databases().catch(() => []) : [];
  await Promise.all(
    list
      .map((d) => d.name)
      .filter((n): n is string => !!n && n.startsWith(CACHE_PREFIX))
      .map((n) => new Promise<void>((resolve) => {
        const r = indexedDB.deleteDatabase(n);
        r.onsuccess = r.onerror = r.onblocked = () => resolve();
      })),
  );
}

export const CACHE_PREFIX = "kal-wavecharts-";

/**
 * A short, stable namespace for a session (FNV-1a of who it is), so the token itself is never stored. Platform tokens
 * carry their claims (base64url JSON before the "."): the same person keeps one cache across tabs and sign-ins;
 * anything else hashes the whole token.
 */
export function cacheNamespace(token: string): string {
  let ident = token;
  try {
    const part = token.split(".")[0] ?? "";
    const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown; kind?: unknown; aud?: unknown };
    if (typeof claims.sub === "string") ident = `${String(claims.kind ?? "")}|${claims.sub}|${String(claims.aud ?? "")}`;
  } catch {
    /* not a platform token: hash it whole */
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < ident.length; i++) {
    h ^= ident.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return CACHE_PREFIX + h.toString(36);
}
