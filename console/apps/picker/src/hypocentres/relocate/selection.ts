/** Choosing the events of a relocation run and summing up what it did. */
import { median } from "../../api";
import { toKm } from "../geometry";

export type Pt = [number, number];

/** Whether a point is inside a polygon (even-odd rule). */
export function insidePolygon([x, y]: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A drawn path thinned to corners at least `minKm` apart, at most `max` of them. */
export function thinPath(path: Pt[], minKm: number, max = 500): Pt[] {
  const out: Pt[] = [];
  for (const p of path) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minKm) out.push(p);
  }
  if (out.length <= max) return out;
  const step = out.length / max;
  return Array.from({ length: max }, (_, i) => out[Math.floor(i * step)]!);
}

/** The distinct event ids, in first-seen order, of the marks inside a lasso (km east and north of the summit). */
export function eventsInLasso(marks: { id: string; x: number; y: number }[], poly: Pt[]): string[] {
  if (poly.length < 3) return [];
  return [...new Set(marks.filter((m) => insidePolygon([m.x, m.y], poly)).map((m) => m.id))];
}

export type Shift = { id: string; horizontalKm: number; depthKm: number; before: Pt; after: Pt; beforeDepth: number; afterDepth: number };

type Point = { latitude: number; longitude: number; depth_km: number };

/** Each relocated event's move, in km from the summit. */
export function shiftsOf(results: { event_id: string; before: Point | null; origin: Point | null }[], summit: { latitude: number; longitude: number }): Shift[] {
  const out: Shift[] = [];
  for (const r of results) {
    if (!r.before || !r.origin) continue;
    const a = toKm(r.before, summit);
    const b = toKm(r.origin, summit);
    out.push({ id: r.event_id, horizontalKm: Math.hypot(b.x - a.x, b.y - a.y), depthKm: r.origin.depth_km - r.before.depth_km, before: [a.x, a.y], after: [b.x, b.y], beforeDepth: r.before.depth_km, afterDepth: r.origin.depth_km });
  }
  return out;
}

/** Counts in `bins` equal bins from 0 to the largest value (at least `floor`). */
export function histogram(values: number[], bins: number, floor = 0.1): { width: number; counts: number[] } {
  const top = Math.max(floor, ...values);
  const width = top / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) counts[Math.min(bins - 1, Math.max(0, Math.floor(v / width)))]!++;
  return { width, counts };
}

export function stats(values: (number | null)[]): { median: number | null; max: number | null } {
  const v = values.filter((x): x is number => x !== null && Number.isFinite(x));
  return { median: median(v), max: v.length ? Math.max(...v) : null };
}

/** The skipped events by reason, most first. */
export function skippedByReason(rows: { skipped: string }[]): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) if (r.skipped) m.set(r.skipped, (m.get(r.skipped) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}
