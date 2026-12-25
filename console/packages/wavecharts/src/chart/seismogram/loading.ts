/** Loading data around the view: ranges fetched once, extended as the analyst pans, loading state. */
import { FINAL_AFTER_MS } from "../../engine";
import type { Seismogram } from "./Seismogram";
import { dataKey } from "./format";
import { FETCH_LIMIT_MS, type SeismoTrack } from "./types";

export function load(c: Seismogram, start: number, end: number): void {
  const pad = Math.min(5 * 60_000, (end - start) * 0.25);
  let a = start - pad;
  let b = Math.min(end + pad, Date.now() + 5_000);
  if (b - a > FETCH_LIMIT_MS) {
    a = start;
    b = Math.min(start + FETCH_LIMIT_MS, b);
  }
  fetchRange(c, a, b);
}

export function ensureLoaded(c: Seismogram): void {
  if (!c.loaded || c.tracks.length === 0) return;
  const { start, end } = c.loaded;
  const span = c.t1 - c.t0;
  if (c.t0 < start) fetchRange(c, Math.max(c.t0 - span * 0.5, start - FETCH_LIMIT_MS), start);
  if (c.t1 > end && end < Date.now()) fetchRange(c, end, Math.min(c.t1 + span * 0.5, end + FETCH_LIMIT_MS, Date.now() + 5_000));
}

export function fetchRange(c: Seismogram, a: number, b: number): void {
  if (b <= a || c.tracks.length === 0) return;
  a = Math.floor(a);
  b = Math.ceil(b);
  c.loaded = c.loaded ? { start: Math.min(c.loaded.start, a), end: Math.max(c.loaded.end, b) } : { start: a, end: b };
  setLoading(c, +1);
  const tracks = sources(c.tracks);
  const client = c.opts.client;
  const final = b + FINAL_AFTER_MS < Date.now();
  const done = (rs: PromiseSettledResult<unknown>[]) => {
    if (c.disposed) return;
    const failed = rs.find((r): r is PromiseRejectedResult => r.status === "rejected");
    c.events.emit("error", failed ? String((failed.reason as Error)?.message ?? failed.reason) : null);
    c.els.forEach((e) => (e.specKey = ""));
    setLoading(c, -1);
    c.schedule(true);
    if (c.loading === 0) markOnce(c, "wavecharts:seis:complete");
  };
  const network = (ts: SeismoTrack[]) =>
    Promise.allSettled(ts.map((t) => (client.cacheEnabled ? client.fetchWaveformCached(dataKey(t.sid), t.sid, a, b, final) : client.fetchWaveform(dataKey(t.sid), t.sid, a, b))))
      .then((rs) => derive(c).then(() => rs))
      .then(done);
  if (!client.cacheEnabled) {
    void network(tracks);
    return;
  }
  // The persistent cache first: what it holds is drawn at once; final windows need no request.
  void Promise.all(tracks.map((t) => client.cachedWaveform(dataKey(t.sid), t.sid, a, b).catch(() => "none" as const))).then((hits) => {
    if (c.disposed) return;
    if (hits.some((h) => h !== "none")) {
      c.els.forEach((e) => (e.specKey = ""));
      c.schedule(true);
    }
    const need = tracks.filter((_, i) => hits[i] !== "final");
    if (need.length) void network(need);
    else void derive(c).then(() => done([]));
  });
}

/** The streams to fetch: each track's own, or a derived track's sources. */
export function sources(tracks: SeismoTrack[]): SeismoTrack[] {
  const out = new Map<string, SeismoTrack>();
  for (const t of tracks) {
    if (!t.derive) out.set(t.sid, t);
    else for (const sid of [t.derive.h1, t.derive.h2]) if (!out.has(sid)) out.set(sid, { id: sid, sid, label: sid });
  }
  return [...out.values()];
}

/** Computes the derived tracks from their sources' held samples. */
function derive(c: Seismogram): Promise<unknown> {
  const done = new Set<string>();
  const jobs: Promise<unknown>[] = [];
  for (const t of c.tracks) {
    const d = t.derive;
    if (!d || done.has(d.pair.r)) continue;
    done.add(d.pair.r);
    jobs.push(
      c.opts.client
        .rotate({ h1: { key: dataKey(d.h1), sid: d.h1 }, h2: { key: dataKey(d.h2), sid: d.h2 }, backAzimuth: d.backAzimuth, out: { r: dataKey(d.pair.r), t: dataKey(d.pair.t) } })
        .catch(() => null),
    );
  }
  return Promise.all(jobs);
}

/** A performance mark, once per chart (the console's load budgets). */
export function markOnce(c: Seismogram, name: string): void {
  if (c.marked.has(name)) return;
  c.marked.add(name);
  try {
    performance.mark(name);
  } catch {
    /* no performance timeline */
  }
}

export function setLoading(c: Seismogram, d: number): void {
  const before = c.loading > 0;
  c.loading += d;
  if (before !== c.loading > 0) c.events.emit("loading", c.loading > 0);
}
