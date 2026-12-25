/** Pure helpers for the source views: colours, sizes, distances and the misfit surface. */
import type { Location, River } from "./api";

type RGB = [number, number, number];
// Perceptual sequential stops (indigo → teal → yellow), as the spectrograms use; the darkest end is skipped.
const SEQ: RGB[] = [
  [45, 22, 112], [59, 82, 160], [38, 130, 166], [31, 168, 150], [84, 197, 104], [168, 219, 52], [232, 226, 40],
];

export function sequential(x: number): string {
  const t = Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0)) * (SEQ.length - 1);
  const a = Math.floor(t);
  const b = Math.min(SEQ.length - 1, a + 1);
  const f = t - a;
  const c = [0, 1, 2].map((i) => Math.round(SEQ[a]![i]! + (SEQ[b]![i]! - SEQ[a]![i]!) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

export const gradient = (dir = "to right") => `linear-gradient(${dir}, ${[0, 0.2, 0.4, 0.6, 0.8, 1].map(sequential).join(",")})`;

/** Mark radius in CSS pixels from A0: 3 to 10, by the square root of its place between the range's ends. */
export function radius(a0: number | null, lo: number, hi: number): number {
  if (a0 === null || !(hi > lo)) return 5;
  return 3 + 7 * Math.sqrt(Math.min(1, Math.max(0, (a0 - lo) / (hi - lo))));
}

export function extent(values: (number | null)[]): { lo: number; hi: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) if (v !== null && Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  return lo <= hi ? { lo, hi } : null;
}

const M_LAT = 110_574;
const M_LON = 111_320;

/** East and north metres of a position from an origin, in the service's local frame. */
export function local(origin: { lat: number; lon: number }, p: { lat: number; lon: number }): { e: number; n: number } {
  return { e: (p.lon - origin.lon) * M_LON * Math.cos((origin.lat * Math.PI) / 180), n: (p.lat - origin.lat) * M_LAT };
}

export function offset(origin: { lat: number; lon: number }, e: number, n: number): { lat: number; lon: number } {
  return { lat: origin.lat + n / M_LAT, lon: origin.lon + e / (M_LON * Math.cos((origin.lat * Math.PI) / 180)) };
}

export type Compass = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";
const COMPASS: Compass[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Distance (m) and compass direction of a source from the summit. */
export function fromSummit(l: Pick<Location, "e_m" | "n_m">): { metres: number; dir: Compass } {
  const deg = ((Math.atan2(l.e_m, l.n_m) * 180) / Math.PI + 360) % 360;
  return { metres: Math.hypot(l.e_m, l.n_m), dir: COMPASS[Math.round(deg / 45) % 8]! };
}

/** The shortest distance (m) from a position to a river's channel, with the nearest river. */
export function nearestRiver(rivers: River[], p: { lat: number; lon: number }): { river: River; metres: number } | null {
  let best: { river: River; metres: number } | null = null;
  for (const r of rivers) {
    const pts = r.channel.map(([lon, lat]) => local(p, { lat, lon }));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1] ?? a;
      const dx = b.e - a.e;
      const dy = b.n - a.n;
      const len = dx * dx + dy * dy;
      const t = len > 0 ? Math.min(1, Math.max(0, -(a.e * dx + a.n * dy) / len)) : 0;
      const d = Math.hypot(a.e + t * dx, a.n + t * dy);
      if (!best || d < best.metres) best = { river: r, metres: d };
    }
  }
  return best;
}

/** The location nearest a time (ms), as an index. */
export function nearestIndex(locs: Location[], ms: number): number {
  let best = -1;
  let gap = Infinity;
  locs.forEach((l, i) => {
    const d = Math.abs(Date.parse(l.time) - ms);
    if (d < gap) (gap = d), (best = i);
  });
  return best;
}

/** Colour limits of a misfit surface: the best value and the 90th percentile, so the minimum's shape shows. */
export function surfaceLimits(m: (number | null)[]): { lo: number; hi: number } | null {
  const v = m.filter((x): x is number => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const lo = v[0]!;
  const hi = v[Math.floor(0.9 * (v.length - 1))]!;
  return { lo, hi: hi > lo ? hi : lo + 0.01 };
}

/** Median of the finite values. */
export function median(v: (number | null)[]): number | null {
  const s = v.filter((x): x is number => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
