/** The persistent cache: rows and windows read from IndexedDB first, fetched and kept when missing. */
import { decodeEnvelope, encodeEnvelope } from "../format";
import type { WaveEngine } from "./WaveEngine";
import { type CacheHit, FINAL_AFTER_MS, type FetchResult, type RowSpec } from "./types";

/** Loads the rows the cache holds; returns, per row, what it had. */
export async function cachedRows(c: WaveEngine, key: string, group: string, rows: RowSpec[]): Promise<CacheHit[]> {
  if (!c.cache) return rows.map(() => "none");
  const entries = await Promise.all(rows.map((r) => c.cache!.get(`${group}|${r.start}`).catch(() => undefined)));
  return entries.map((e) => {
    if (!e) return "none";
    c.loadEnvelope(key, e.bytes.slice(0));
    return e.final ? "final" : "stale";
  });
}

/**
 * Fetches a run of contiguous rows as one envelope, loads it, and stores each row in the cache; returns, per row,
 * whether it is now final.
 */
export async function fetchRows(c: WaveEngine, key: string, group: string, url: string, token: string | null, bucketMs: number, rows: RowSpec[], now: number): Promise<boolean[]> {
  const body = await c.fetchBody(url, token);
  const final = rows.map((r) => r.end + FINAL_AFTER_MS < now);
  const e = body ? decodeEnvelope(body) : null;
  if (body) c.loadEnvelope(key, body.slice(0));
  if (c.cache) {
    for (const [i, r] of rows.entries()) {
      let min = new Float32Array(0);
      let max = new Float32Array(0);
      if (e && e.min.length) {
        const i0 = Math.max(0, Math.round((r.start - e.startMs) / bucketMs));
        const i1 = Math.min(e.min.length, Math.round((r.end - e.startMs) / bucketMs));
        if (i1 > i0) {
          min = e.min.slice(i0, i1);
          max = e.max.slice(i0, i1);
        }
      }
      const start = e && min.length ? e.startMs + Math.max(0, Math.round((r.start - e.startMs) / bucketMs)) * bucketMs : r.start;
      void c.cache.put({ key: `${group}|${r.start}`, group, final: final[i]!, savedAt: now, bytes: encodeEnvelope({ startMs: start, bucketMs, min, max }) });
    }
  }
  return final;
}

/** Loads a cached waveform window: the exact one if final, else the newest of its group (drawn, then refreshed). */
export async function cachedWaveform(c: WaveEngine, key: string, cacheKey: string, group: string): Promise<CacheHit> {
  if (!c.cache) return "none";
  const exact = await c.cache.get(cacheKey).catch(() => undefined);
  const e = exact?.final ? exact : await c.cache.latest(group).catch(() => undefined);
  if (!e) return "none";
  c.loadWaveform(key, e.bytes.slice(0));
  return e.final && e.key === cacheKey ? "final" : "stale";
}

export async function fetchWaveformCached(c: WaveEngine, key: string, url: string, token: string | null, cacheKey: string, group: string, final: boolean): Promise<FetchResult> {
  const body = await c.fetchBody(url, token);
  if (!body) return { status: 204, segments: 0, samples: 0, startMs: null, endMs: null };
  if (c.cache) void c.cache.put({ key: cacheKey, group, final, savedAt: Date.now(), bytes: body.slice(0) });
  return c.loadWaveform(key, body);
}
