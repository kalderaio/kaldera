/**
 * Snapshots of small, slow-changing query results (the stream list, volcanoes, event types) in localStorage, so a
 * reload renders at once from the last answer while the query refreshes in the background. They are
 * kept per person (who they are and what they may read), and deleted on sign-out (clearBrowserData).
 */
import { getToken } from "./api";
import { SNAPSHOT_PREFIX } from "./session";

const MAX_BYTES = 256 * 1024;

/** Who the session is, as a short hash of the principal the token names (or of the token when it names none). */
export function identityKey(token: string | null): string {
  if (!token) return "anon";
  let ident = token;
  try {
    const claims = JSON.parse(atob((token.split(".")[0] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown; kind?: unknown; aud?: unknown };
    if (typeof claims.sub === "string") ident = `${String(claims.kind ?? "")}|${claims.sub}|${String(claims.aud ?? "")}`;
  } catch {
    /* not a platform token */
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < ident.length; i++) {
    h ^= ident.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function storageKey(name: string): string {
  return `${SNAPSHOT_PREFIX}${identityKey(getToken())}.${name}`;
}

/** Options for useQuery: the last answer as initial data, marked stale so it is refreshed at once. */
export function snapshotOptions<T>(name: string): { initialData?: T; initialDataUpdatedAt?: number } {
  try {
    const raw = localStorage.getItem(storageKey(name));
    if (!raw) return {};
    return { initialData: JSON.parse(raw) as T, initialDataUpdatedAt: 0 };
  } catch {
    return {};
  }
}

/** Saves a query's answer (skipped when large). */
export function saveSnapshot(name: string, data: unknown): void {
  try {
    const raw = JSON.stringify(data);
    if (raw.length <= MAX_BYTES) localStorage.setItem(storageKey(name), raw);
  } catch {
    /* storage full or unavailable: the snapshot is only an optimisation */
  }
}

/** Wraps a query function so each answer is saved as the snapshot. */
export function withSnapshot<T>(name: string, fn: () => Promise<T>): () => Promise<T> {
  return async () => {
    const d = await fn();
    saveSnapshot(name, d);
    return d;
  };
}
