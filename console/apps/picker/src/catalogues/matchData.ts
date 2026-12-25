/** What the match map and time axis draw: two sides of events and the pairs between them, from a plan or a matching. */
import type { EventPoint, ImportAction, ImportPlan, Matching, MatchTolerance } from "../api/catalogues";

export type DrawPoint = { key: string; time: number; lat: number | null; lon: number | null; magnitude: number | null; magnitudeType: string };
export type DrawPair = { left: string; right: string };
export type Drawing = { left: DrawPoint[]; right: DrawPoint[]; pairs: DrawPair[] };

const point = (e: EventPoint, key: string): DrawPoint => ({
  key,
  time: Date.parse(e.time),
  lat: e.latitude,
  lon: e.longitude,
  magnitude: e.magnitude,
  magnitudeType: e.magnitude_type,
});

/** Incoming events are keyed by their place in the plan: new ones have no id until stored, and skipped ones are not drawn. */
export const incomingKey = (i: number) => `in:${i}`;

export function planDrawing(plan: Pick<ImportPlan, "events" | "local">): Drawing {
  const left: DrawPoint[] = [];
  const pairs: DrawPair[] = [];
  plan.events.forEach((e, i) => {
    if (e.action === "skip") return;
    left.push(point(e, incomingKey(i)));
    if (e.match) pairs.push({ left: incomingKey(i), right: e.match.right });
  });
  return { left, right: plan.local.map((e) => point(e, e.id)), pairs };
}

export function matchingDrawing(m: Pick<Matching, "left" | "right" | "pairs">): Drawing {
  return { left: m.left.map((e) => point(e, e.id)), right: m.right.map((e) => point(e, e.id)), pairs: m.pairs.map((p) => ({ left: p.left, right: p.right })) };
}

/** How many incoming events each action has, in the plan's order of actions. */
export function actionCounts(events: readonly { action: ImportAction }[]): Record<ImportAction, number> {
  const out: Record<ImportAction, number> = { new: 0, update: 0, unchanged: 0, skip: 0 };
  for (const e of events) out[e.action] += 1;
  return out;
}

const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON = 111.32;

/** East and north of an origin in km, on a local flat projection (good to a few hundred km). */
export function toKm(origin: { latitude: number; longitude: number }, lat: number, lon: number): { x: number; y: number } {
  return { x: (lon - origin.longitude) * KM_PER_DEG_LON * Math.cos((origin.latitude * Math.PI) / 180), y: (lat - origin.latitude) * KM_PER_DEG_LAT };
}

/** The centre of every located point, for a volcano without a summit. */
export function centreOf(points: readonly DrawPoint[]): { latitude: number; longitude: number } | null {
  const located = points.filter((p) => p.lat != null && p.lon != null);
  if (located.length === 0) return null;
  return { latitude: located.reduce((a, p) => a + p.lat!, 0) / located.length, longitude: located.reduce((a, p) => a + p.lon!, 0) / located.length };
}

const NICE = [1, 2, 2.5, 5, 10];

/** The smallest 1, 2, 2.5 or 5 × 10ⁿ at or above v. */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return NICE.find((n) => n * p >= v - 1e-9)! * p;
}

/** Half the side of the square map in km: every located point fits, and never less than `min`. */
export function mapHalfWidth(origin: { latitude: number; longitude: number }, points: readonly DrawPoint[], min = 5): number {
  let far = 0;
  for (const p of points) {
    if (p.lat == null || p.lon == null) continue;
    const { x, y } = toKm(origin, p.lat, p.lon);
    far = Math.max(far, Math.abs(x), Math.abs(y));
  }
  return Math.max(min, niceCeil(far * 1.05));
}

/** A scale bar of a round length, about a fifth of the map's side. */
export function scaleBarKm(halfWidth: number): number {
  const target = (2 * halfWidth) / 5;
  const p = 10 ** Math.floor(Math.log10(target));
  return [5, 2.5, 2, 1].map((n) => n * p).find((n) => n <= target) ?? p;
}

/** The time span drawn: every point, padded by a twentieth on each side (a minute when there is a single time). */
export function timeExtent(d: Drawing): { start: number; end: number } | null {
  const times = [...d.left, ...d.right].map((p) => p.time).filter((t) => Number.isFinite(t));
  if (times.length === 0) return null;
  const lo = Math.min(...times);
  const hi = Math.max(...times);
  const pad = hi > lo ? (hi - lo) / 20 : 60_000;
  return { start: lo - pad, end: hi + pad };
}

/** Which keys on each side have a partner. */
export function pairedKeys(d: Drawing): { left: Set<string>; right: Set<string> } {
  return { left: new Set(d.pairs.map((p) => p.left)), right: new Set(d.pairs.map((p) => p.right)) };
}

export type ToleranceForm = { time_s: string; distance_km: string; magnitude: string };

export const TOLERANCE_MAX: MatchTolerance = { time_s: 300, distance_km: 1000, magnitude: 5 };

export const toleranceForm = (m: MatchTolerance): ToleranceForm => ({ time_s: String(m.time_s), distance_km: String(m.distance_km), magnitude: String(m.magnitude) });

/** The tolerances typed, or null while one is empty, not positive or above the server's limit. */
export function parseTolerance(f: ToleranceForm): MatchTolerance | null {
  const out = {} as MatchTolerance;
  for (const k of Object.keys(TOLERANCE_MAX) as (keyof MatchTolerance)[]) {
    const v = Number(f[k]);
    if (f[k].trim() === "" || !Number.isFinite(v) || v <= 0 || v > TOLERANCE_MAX[k]) return null;
    out[k] = v;
  }
  return out;
}
