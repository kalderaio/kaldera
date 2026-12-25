import type { Windows } from "./api";

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** The point at distance m along a bearing (degrees clockwise from north) from a start. */
export function destination(lon: number, lat: number, bearingDeg: number, m: number): { lon: number; lat: number } {
  const d = m / R;
  const b = rad(bearingDeg);
  const p1 = rad(lat);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = rad(lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lon: ((deg(l2) + 540) % 360) - 180, lat: deg(p2) };
}

/** Local metres east and north of the elements' centre (an array spans at most a few kilometres). */
export function localXY(points: { lon: number; lat: number }[]): { x: number; y: number }[] {
  if (points.length === 0) return [];
  const lon0 = points.reduce((s, p) => s + p.lon, 0) / points.length;
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const k = Math.cos(rad(lat0));
  return points.map((p) => ({ x: rad(p.lon - lon0) * R * k, y: rad(p.lat - lat0) * R }));
}

/** The smallest signed difference a - b in degrees. */
export function angleDiff(a: number, b: number): number {
  const d = ((((a - b + 180) % 360) + 360) % 360) - 180;
  return d === -180 ? 180 : d;
}

/** A round step for an axis or a scale bar: 1, 2 or 5 × 10ⁿ at most max. */
export function niceStep(max: number): number {
  if (!(max > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  for (const m of [5, 2, 1]) if (m * p <= max) return m * p;
  return p;
}

export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/** Correlation colour ramp from incoherent (cool, faint) to coherent (hot), shared by the plot and its legend. */
export const CORR_STOPS: [number, string][] = [
  [0, "#8b97a6"],
  [0.4, "#3b82f6"],
  [0.6, "#14b8a6"],
  [0.8, "#f59e0b"],
  [1, "#e11d48"],
];

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

export function corrColour(c: number): string {
  const v = Math.max(0, Math.min(1, c));
  for (let i = 1; i < CORR_STOPS.length; i++) {
    const [b, cb] = CORR_STOPS[i]!;
    const [a, ca] = CORR_STOPS[i - 1]!;
    if (v <= b) {
      const f = (v - a) / (b - a);
      const x = hex(ca);
      const y = hex(cb);
      return `rgb(${x.map((q, j) => Math.round(q + (y[j]! - q) * f)).join(",")})`;
    }
  }
  return CORR_STOPS[CORR_STOPS.length - 1]![1];
}

export type WindowPoint = { t: number; baz: number; corr: number; vel: number; pa: number };

/** Columns into points, thinned for drawing: past budget, weak windows go first, then every k-th is kept. */
export function windowPoints(w: Windows | undefined, budget = 5000): WindowPoint[] {
  if (!w) return [];
  const n = Math.min(w.t.length, w.baz_deg.length, w.correlation.length);
  let out: WindowPoint[] = [];
  for (let i = 0; i < n; i++) out.push({ t: w.t[i]!, baz: w.baz_deg[i]!, corr: w.correlation[i]!, vel: w.velocity_m_s[i] ?? 0, pa: w.rms_pa[i] ?? 0 });
  if (out.length > budget) out = out.filter((p) => p.corr >= 0.5);
  if (out.length > budget) {
    const k = Math.ceil(out.length / budget);
    out = out.filter((_, i) => i % k === 0);
  }
  return out.sort((a, b) => a.corr - b.corr);
}

export const RANGES = [1, 6, 24, 168] as const;
export type RangeH = (typeof RANGES)[number];

export function span(hours: number, now: number): { from: string; to: string } {
  const to = Math.ceil(now / 60_000) * 60_000;
  return { from: new Date(to - hours * 3600_000).toISOString(), to: new Date(to).toISOString() };
}

/** The compass point of a bearing, as an index into N, NE, E … NW. */
export const compass8 = (b: number) => Math.round((((b % 360) + 360) % 360) / 45) % 8;

export const COMPASS = ["compass0", "compass1", "compass2", "compass3", "compass4", "compass5", "compass6", "compass7"] as const;

/** Initial bearing (degrees clockwise from north) and distance in km from one point to another. */
export function bearingTo(a: { lon: number; lat: number }, b: { lon: number; lat: number }): { azimuth_deg: number; distance_km: number } {
  const p1 = rad(a.lat);
  const p2 = rad(b.lat);
  const dl = rad(b.lon - a.lon);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return { azimuth_deg: (deg(Math.atan2(y, x)) + 360) % 360, distance_km: (2 * R * Math.asin(Math.sqrt(Math.min(1, h)))) / 1000 };
}

export type ElementDoc = { station: string; location?: string; lon?: number; lat?: number; elevation_m?: number };
export type ArrayDoc = { id: string; name?: string; channel?: string; seismic?: string; elements: ElementDoc[] };
export type ArraysDoc = {
  vent?: { lon: number; lat: number };
  arrays: ArrayDoc[];
  processing?: Record<string, number | [number, number]>;
  detection?: Record<string, number | [number, number]>;
  alarm?: Record<string, number>;
};

export function newArraysDoc(): ArraysDoc {
  return { arrays: [{ id: "A1", name: "", channel: "BDF", elements: [{ station: "" }, { station: "" }, { station: "" }] }] };
}

/** How many leaves differ between two documents. */
export function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return a === undefined && b === undefined ? 0 : 1;
}

/** A value set at a path of a section (or removed when undefined), leaving the rest of the document as it was. */
export function setIn<T extends Record<string, unknown>>(obj: T | undefined, key: string, v: unknown): T {
  const out = { ...(obj ?? {}) } as Record<string, unknown>;
  if (v === undefined) delete out[key];
  else out[key] = v;
  return out as T;
}
