import type { Scene } from "./api";

/** A point of the scene: metres east and north of the summit, metres above sea level. */
export type P3 = { e: number; n: number; z: number };
export type Pt = { x: number; y: number };

/** Heights over the scene: the deployment's elevation grid, or a profile through the summit and the stations. */
export type Ground = { height: (e: number, n: number) => number; radius: number; source: "dem" | "stations" };

/** Piecewise-linear height by distance from the summit through known points, falling on past the last one. */
export function radialProfile(summit: number, points: { r: number; z: number }[]): (r: number) => number {
  const pts = [{ r: 0, z: summit }, ...points.filter((p) => p.r > 50).sort((a, b) => a.r - b.r)];
  const merged: { r: number; z: number }[] = [];
  for (const p of pts) {
    const last = merged[merged.length - 1];
    if (last && p.r - last.r < 300) {
      last.z = (last.z + p.z) / 2;
      last.r = (last.r + p.r) / 2;
    } else merged.push({ ...p });
  }
  if (merged.length === 1) return (r) => Math.max(0, summit - r * 0.3);
  const end = merged[merged.length - 1]!;
  const prev = merged[merged.length - 2]!;
  const tail = Math.max(0.05, Math.min(0.5, (prev.z - end.z) / Math.max(1, end.r - prev.r)));
  return (r) => {
    if (r >= end.r) return Math.max(0, end.z - (r - end.r) * tail);
    for (let i = 1; i < merged.length; i++) {
      const a = merged[i - 1]!;
      const b = merged[i]!;
      if (r <= b.r) return a.z + ((b.z - a.z) * (r - a.r)) / (b.r - a.r);
    }
    return end.z;
  };
}

/** The ground of a scene, wide enough for its stations. */
export function groundOf(scene: Scene): Ground {
  const summit = scene.volcano.summit?.elevation_m ?? 0;
  const far = Math.max(4000, ...scene.stations.map((s) => Math.hypot(s.e_m, s.n_m)));
  const radius = Math.min(25_000, Math.ceil((far * 1.2) / 1000) * 1000);
  const t = scene.terrain;
  if (t && t.cols > 1) {
    const profile = radialProfile(summit, scene.stations.map((s) => ({ r: Math.hypot(s.e_m, s.n_m), z: s.elevation_m })));
    const height = (e: number, n: number) => {
      const c = (e - t.e0_m) / t.step_m;
      const r = (n - t.n0_m) / t.step_m;
      const c0 = Math.floor(c);
      const r0 = Math.floor(r);
      if (c0 < 0 || r0 < 0 || c0 >= t.cols - 1 || r0 >= t.rows - 1) return profile(Math.hypot(e, n));
      const at = (rr: number, cc: number) => t.elevation_m[rr * t.cols + cc];
      const v = [at(r0, c0), at(r0, c0 + 1), at(r0 + 1, c0), at(r0 + 1, c0 + 1)];
      if (v.some((x) => x === null || x === undefined)) return profile(Math.hypot(e, n));
      const fx = c - c0;
      const fy = r - r0;
      return v[0]! * (1 - fx) * (1 - fy) + v[1]! * fx * (1 - fy) + v[2]! * (1 - fx) * fy + v[3]! * fx * fy;
    };
    return { height, radius: Math.min(radius, Math.abs(t.e0_m)), source: "dem" };
  }
  const profile = radialProfile(summit, scene.stations.map((s) => ({ r: Math.hypot(s.e_m, s.n_m), z: s.elevation_m })));
  return { height: (e, n) => profile(Math.hypot(e, n)), radius, source: "stations" };
}

/** An oblique view: turned by azimuth (degrees, the direction looked towards), tilted down by tilt, scaled. */
export type View = { azimuth: number; tilt: number; scale: number; cx: number; cy: number; exaggeration: number };

export function project(v: View) {
  const a = (v.azimuth * Math.PI) / 180;
  const t = (v.tilt * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const ct = Math.cos(t);
  const st = Math.sin(t);
  return (p: P3): Pt & { depth: number } => {
    // Across the view (right) and into it (forward), in the horizontal plane.
    const right = p.e * ca - p.n * sa;
    const forward = p.e * sa + p.n * ca;
    const z = p.z * v.exaggeration;
    return { x: v.cx + right * v.scale, y: v.cy - (forward * st + z * ct) * v.scale, depth: forward * ct - z * st };
  };
}

/** Distance along a section line through the summit (azimuth in degrees) and across it. */
export function onSection(e: number, n: number, azimuth: number): { along: number; across: number } {
  const a = (azimuth * Math.PI) / 180;
  return { along: e * Math.sin(a) + n * Math.cos(a), across: e * Math.cos(a) - n * Math.sin(a) };
}

/** Round tick values covering [lo, hi]. */
export function ticks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** Hypocentre colours from shallow to deep: one hue ramp that reads in both themes. */
const RAMP = ["#f59e0b", "#ef6c3a", "#dc3f5c", "#b4307a", "#7e3a96", "#4c4aa8"];
export function depthColor(elevation: number, top: number, bottom: number): string {
  const f = Math.max(0, Math.min(1, (top - elevation) / Math.max(1, top - bottom)));
  return RAMP[Math.min(RAMP.length - 1, Math.floor(f * RAMP.length))]!;
}
export const DEPTH_RAMP = RAMP;

/** Metres of scene per mm/yr, so the longest vector is about `target` metres. */
export function arrowScale(vectors: { ve: number; vn: number; vu: number }[], target: number): number {
  const longest = Math.max(1, ...vectors.map((v) => Math.hypot(v.ve, v.vn, v.vu)));
  return target / longest;
}

/** The depth range a scene needs: from the summit to below its deepest hypocentre and its source. */
export function depthRange(scene: Scene): { top: number; bottom: number } {
  const top = scene.volcano.summit?.elevation_m ?? 0;
  const lows = [-3000, ...scene.hypocentres.rows.map((h) => h.elevation_m), scene.source ? scene.source.elevation_m - Math.max(500, scene.source.sigma_depth_m) : 0];
  const bottom = Math.floor((Math.min(...lows) - 500) / 1000) * 1000;
  return { top, bottom: Math.max(bottom, -40_000) };
}

/** A source's drawn radius in metres: grows with the logarithm of its volume change. */
export function sourceRadius(dv: number): number {
  const v = Math.abs(dv);
  if (v < 1) return 150;
  return Math.max(150, Math.min(900, 120 * Math.log10(v) - 380));
}

/** Age in [0, 1] of a time within a window ending at `at`: 0 is newest. */
export function ageOf(time: string, at: string, days: number): number {
  return Math.max(0, Math.min(1, (Date.parse(at) - Date.parse(time)) / (days * 86_400_000)));
}

/** A volume change per year in words-free numbers: 2.4 × 10⁶. */
const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** A number as mantissa × 10 to a superscript power, e.g. 2.39 × 10⁶, with the mantissa formatted for the locale. */
export function sciText(v: number, format: (n: number) => string): string {
  const { mantissa, exponent } = sci(v);
  if (exponent >= -2 && exponent <= 3) return format(v);
  const power = String(Math.abs(exponent)).split("").map((d) => SUPERSCRIPT[Number(d)]).join("");
  return `${format(mantissa)} × 10${exponent < 0 ? "⁻" : ""}${power}`;
}

export function sci(v: number): { mantissa: number; exponent: number } {
  if (v === 0) return { mantissa: 0, exponent: 0 };
  const exponent = Math.floor(Math.log10(Math.abs(v)));
  return { mantissa: v / 10 ** exponent, exponent };
}
