export type Cell = { start: number; files: number };

/** Every bucket of [from, to), aligned to the bucket size, with empty ones as 0. */
export function cells(buckets: { start: string; files: number }[], from: string | number, to: string | number, bucketS: number): Cell[] {
  const have = new Map(buckets.map((b) => [Date.parse(b.start), b.files]));
  const step = bucketS * 1000;
  const begin = Math.floor(ms(from) / step) * step;
  const end = ms(to);
  const out: Cell[] = [];
  for (let t = begin; t < end; t += step) out.push({ start: t, files: have.get(t) ?? 0 });
  return out;
}

const ms = (v: string | number) => (typeof v === "number" ? v : Date.parse(v));

/** Where `t` falls along [from, to), 0 to 1. */
export function fractionOf(t: number, from: number, to: number): number {
  if (to <= from) return 0;
  return Math.min(1, Math.max(0, (t - from) / (to - from)));
}

/** The time at fraction `f` of [from, to). */
export function timeAt(f: number, from: number, to: number): number {
  return Math.round(from + Math.min(1, Math.max(0, f)) * (to - from));
}

/** Rounds down to a step, for a keyboard-driven playhead. */
export const snap = (t: number, stepMs: number) => Math.floor(t / stepMs) * stepMs;

const STEPS = [60, 120, 300, 600, 900, 1800, 3600];

/**
 * A bucket for the captures-per-camera chart: a round step giving about `target` columns. Under an hour the
 * per-stream histogram serves it; from an hour up, whole hours of the usage API (at most 1000 buckets).
 */
export function bucketFor(spanMs: number, target = 96): number {
  const raw = spanMs / 1000 / target;
  const step = STEPS.find((s) => s >= raw);
  if (step) return step;
  const hours = Math.ceil(raw / 3600);
  return Math.max(hours, Math.ceil(spanMs / 3600_000 / 1000)) * 3600;
}

export type Matrix = { rows: { sid: string; cells: Cell[]; total: number }[]; max: number; columns: number[] };

/** Files per camera per bucket, every bucket present, rows in the order of `sids`. */
export function captureMatrix(streams: { sid: string; buckets: { start: string; files: number }[] }[], sids: string[], from: string, to: string, bucketS: number): Matrix {
  const bySid = new Map(streams.map((s) => [s.sid, s.buckets]));
  const rows = sids.map((sid) => {
    const c = cells(bySid.get(sid) ?? [], from, to, bucketS);
    return { sid, cells: c, total: c.reduce((n, x) => n + x.files, 0) };
  });
  const max = Math.max(0, ...rows.flatMap((r) => r.cells.map((c) => c.files)));
  const columns = rows[0]?.cells.map((c) => c.start) ?? cells([], from, to, bucketS).map((c) => c.start);
  return { rows, max, columns };
}

/** 0 to 4: none, then quartiles of the busiest cell, so a quiet camera still shows. */
export function level(files: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (files <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((files / max) * 4))) as 1 | 2 | 3 | 4;
}
