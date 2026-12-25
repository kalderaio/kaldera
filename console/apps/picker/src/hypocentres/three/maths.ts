/**
 * The geometry of the 3D view, free of any renderer. Positions are kilometres east (x), north (y) and up (above sea
 * level) of the summit; the renderer's axes are x east, y up, z south.
 */
import { niceStep } from "../geometry";

export type Vec3 = [number, number, number];

/** East, north and up as the renderer's x, y, z. */
export const toWorld = (x: number, y: number, up: number): Vec3 => [x, up, -y];

// ---- terrain ---------------------------------------------------------------------------------------------------

/** Heights in km above sea level on a square grid, row by row from the south-west corner; NaN where unknown. */
export type Grid = { x0: number; y0: number; step: number; cols: number; rows: number; up: Float32Array };

export type TerrainDto = { e0_m: number; n0_m: number; step_m: number; cols: number; rows: number; elevation_m: (number | null)[] };

/** The service's grid (metres from its own origin) in km from the page's summit, `shift` km away from that origin. */
export function gridOf(t: TerrainDto, shift: { x: number; y: number } = { x: 0, y: 0 }): Grid | null {
  if (t.cols < 2 || t.rows < 2 || t.elevation_m.length !== t.cols * t.rows) return null;
  const up = Float32Array.from(t.elevation_m, (v) => (v === null ? NaN : v / 1000));
  return { x0: t.e0_m / 1000 + shift.x, y0: t.n0_m / 1000 + shift.y, step: t.step_m / 1000, cols: t.cols, rows: t.rows, up };
}

export function heightRange(g: Grid): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of g.up) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi >= lo ? [lo, hi] : null;
}

/** The ground's height at a point, between the grid's points; null outside it or next to a hole. */
export function groundAt(g: Grid, x: number, y: number): number | null {
  const c = (x - g.x0) / g.step;
  const r = (y - g.y0) / g.step;
  if (!(c >= 0 && r >= 0 && c <= g.cols - 1 && r <= g.rows - 1)) return null;
  const c0 = Math.min(g.cols - 2, Math.floor(c));
  const r0 = Math.min(g.rows - 2, Math.floor(r));
  const fc = c - c0;
  const fr = r - r0;
  const at = (i: number, j: number) => g.up[j * g.cols + i]!;
  const v = (at(c0, r0) * (1 - fc) + at(c0 + 1, r0) * fc) * (1 - fr) + (at(c0, r0 + 1) * (1 - fc) + at(c0 + 1, r0 + 1) * fc) * fr;
  return Number.isNaN(v) ? null : v;
}

/** Two triangles for each cell whose four corners are known, wound to face up. */
export function cellIndices(g: Grid): Uint32Array {
  const out: number[] = [];
  for (let r = 0; r + 1 < g.rows; r++) {
    for (let c = 0; c + 1 < g.cols; c++) {
      const a = r * g.cols + c;
      const n = a + g.cols;
      if (Number.isNaN(g.up[a]! + g.up[a + 1]! + g.up[n]! + g.up[n + 1]!)) continue;
      out.push(a, a + 1, n, a + 1, n + 1, n);
    }
  }
  return Uint32Array.from(out);
}

/** Light from the north-west, 45° up, on each point's slope: 0 in full shade to 1 facing the light. */
export function hillshade(g: Grid): Float32Array {
  const out = new Float32Array(g.up.length);
  const s = Math.SQRT1_2;
  const light = [-s * s, s * s, s] as const;
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const i = r * g.cols + c;
      const here = g.up[i]!;
      const pick = (cc: number, rr: number) => {
        const v = cc < 0 || rr < 0 || cc >= g.cols || rr >= g.rows ? NaN : g.up[rr * g.cols + cc]!;
        return Number.isNaN(v) ? null : v;
      };
      const slope = (a: number | null, b: number | null) => (a !== null && b !== null ? (b - a) / (2 * g.step) : b !== null ? (b - here) / g.step : a !== null ? (here - a) / g.step : 0);
      const dx = slope(pick(c - 1, r), pick(c + 1, r));
      const dy = slope(pick(c, r - 1), pick(c, r + 1));
      out[i] = Number.isNaN(here) ? 0 : Math.max(0, (-dx * light[0] - dy * light[1] + light[2]) / Math.hypot(dx, dy, 1));
    }
  }
  return out;
}

export type ContourLine = { up: number; major: boolean; /** x, y pairs, two points to a segment. */ xy: number[] };

/** Contour lines by marching squares, about ten between the lowest and the highest ground; every fifth is major. */
export function contours(g: Grid): { stepKm: number; lines: ContourLine[] } {
  const range = heightRange(g);
  if (!range || range[1] - range[0] < 1e-4) return { stepKm: 0, lines: [] };
  const stepKm = niceStep(range[1] - range[0], 12);
  const lines: ContourLine[] = [];
  for (let k = Math.ceil(range[0] / stepKm); k * stepKm <= range[1]; k++) {
    // A hair off the level, so ground that lies exactly on it does not give lines of no length.
    const level = k * stepKm + 1e-7;
    const xy: number[] = [];
    for (let r = 0; r + 1 < g.rows; r++) {
      for (let c = 0; c + 1 < g.cols; c++) {
        const i = r * g.cols + c;
        const v = [g.up[i]!, g.up[i + 1]!, g.up[i + g.cols + 1]!, g.up[i + g.cols]!];
        if (Number.isNaN(v[0]! + v[1]! + v[2]! + v[3]!)) continue;
        const corner = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]];
        const cut: number[][] = [];
        for (let e = 0; e < 4; e++) {
          const a = v[e]!;
          const b = v[(e + 1) % 4]!;
          if (a < level === b < level) continue;
          const f = (level - a) / (b - a);
          const p = corner[e]!;
          const q = corner[(e + 1) % 4]!;
          cut.push([p[0]! + f * (q[0]! - p[0]!), p[1]! + f * (q[1]! - p[1]!)]);
        }
        for (let s = 0; s + 1 < cut.length; s += 2) for (const p of [cut[s]!, cut[s + 1]!]) xy.push(g.x0 + p[0]! * g.step, g.y0 + p[1]! * g.step);
      }
    }
    if (xy.length) lines.push({ up: k * stepKm, major: k % 5 === 0, xy });
  }
  return { stepKm, lines };
}

// ---- the slicing plane -----------------------------------------------------------------------------------------

/** A vertical plane along `azimuth` (degrees from north), `offset` km to the right of the summit, `thickness` km thick. */
export type Slice = { azimuth: number; offset: number; thickness: number };

const RAD = Math.PI / 180;

/** Along the plane from the foot of the summit's perpendicular, and across it (positive to the right of its azimuth). */
export function acrossSlice(x: number, y: number, s: Slice): { along: number; across: number } {
  const a = s.azimuth * RAD;
  return { along: x * Math.sin(a) + y * Math.cos(a), across: x * Math.cos(a) - y * Math.sin(a) - s.offset };
}

export const inSlice = (x: number, y: number, s: Slice) => Math.abs(acrossSlice(x, y, s).across) <= s.thickness / 2;

/** Where the plane crosses the square of half side `half`: its two ends in x, y; null when it misses. */
export function sliceEnds(s: Slice, half: number): [[number, number], [number, number]] | null {
  const a = s.azimuth * RAD;
  const u = [Math.sin(a), Math.cos(a)] as const;
  const p = [Math.cos(a) * s.offset, -Math.sin(a) * s.offset] as const;
  let lo = -Infinity;
  let hi = Infinity;
  for (const k of [0, 1] as const) {
    if (Math.abs(u[k]) < 1e-9) {
      if (Math.abs(p[k]) > half) return null;
      continue;
    }
    const t1 = (-half - p[k]) / u[k];
    const t2 = (half - p[k]) / u[k];
    lo = Math.max(lo, Math.min(t1, t2));
    hi = Math.min(hi, Math.max(t1, t2));
  }
  if (!(hi > lo)) return null;
  return [[p[0] + lo * u[0], p[1] + lo * u[1]], [p[0] + hi * u[0], p[1] + hi * u[1]]];
}

/** The ground along the plane, west or south end first as the plane runs: x, y, up; unknown ground is left out. */
export function groundProfile(g: Grid, s: Slice, half: number, points = 240): Vec3[] {
  const ends = sliceEnds(s, half);
  if (!ends) return [];
  const [a, b] = ends;
  const out: Vec3[] = [];
  for (let i = 0; i <= points; i++) {
    const f = i / points;
    const x = a[0] + f * (b[0] - a[0]);
    const y = a[1] + f * (b[1] - a[1]);
    const up = groundAt(g, x, y);
    if (up !== null) out.push([x, y, up]);
  }
  return out;
}

// ---- uncertainty -----------------------------------------------------------------------------------------------

export type Uncertain = { semi_major_km: number | null; semi_minor_km?: number | null; azimuth_deg?: number | null; depth_uncertainty_km: number | null };

/**
 * One standard deviation as an ellipsoid: horizontal semi-axes and the direction of the longer one, and the depth's.
 * Without the shorter axis or its direction the horizontal part is a circle of the longer one, so it is never drawn
 * smaller than it may be. Null when either part is unknown.
 */
export function ellipsoidOf(u: Uncertain): { major: number; minor: number; vertical: number; azimuth: number } | null {
  if (!(u.semi_major_km !== null && u.semi_major_km > 0) || !(u.depth_uncertainty_km !== null && u.depth_uncertainty_km > 0)) return null;
  const known = !!u.semi_minor_km && u.semi_minor_km > 0 && u.azimuth_deg !== null && u.azimuth_deg !== undefined;
  return { major: u.semi_major_km, minor: known ? u.semi_minor_km! : u.semi_major_km, vertical: u.depth_uncertainty_km, azimuth: known ? u.azimuth_deg! : 0 };
}

/** The unit sphere's x, y, z axes sent to the ellipsoid's major, vertical and minor axes, in the renderer's axes. */
export function ellipsoidBasis(e: { major: number; minor: number; vertical: number; azimuth: number }): [Vec3, Vec3, Vec3] {
  const a = e.azimuth * RAD;
  return [
    [e.major * Math.sin(a), 0, -e.major * Math.cos(a)],
    [0, e.vertical, 0],
    [e.minor * Math.cos(a), 0, e.minor * Math.sin(a)],
  ];
}

// ---- colour ----------------------------------------------------------------------------------------------------

export type Rgb = Vec3;

const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;

export function ramp(stops: readonly string[], f: number): Rgb {
  const k = Math.max(0, Math.min(1, Number.isFinite(f) ? f : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(k));
  const a = hex(stops[i]!);
  const b = hex(stops[i + 1]!);
  return [0, 1, 2].map((j) => a[j]! + (k - i) * (b[j]! - a[j]!)) as Rgb;
}

/** Viridis without its palest end, which would vanish on a white page; shallow or old first. */
export const SCALE = ["#7ad151", "#35b779", "#1f9e89", "#26828e", "#31688e", "#3e4989", "#482878"] as const;
/** Lowland to summit. */
export const RELIEF = ["#7d9b76", "#a9b683", "#cdbf8f", "#b99a73", "#967a66", "#b5aca6", "#e8e6e3"] as const;

// ---- choosing with the pointer ---------------------------------------------------------------------------------

/** The mark under the pointer: of those it is on, the nearest to the eye, which is the one seen; else the closest within `slack` pixels. */
export function nearestMark(marks: Iterable<{ i: number; px: number; py: number; depth: number; r: number }>, px: number, py: number, slack = 4): number | null {
  let on: { i: number; depth: number } | null = null;
  let by: { i: number; gap: number } | null = null;
  for (const m of marks) {
    const gap = Math.hypot(m.px - px, m.py - py) - m.r;
    if (gap <= 0) {
      if (!on || m.depth < on.depth) on = m;
    } else if (gap <= slack && (!by || gap < by.gap)) by = { i: m.i, gap };
  }
  return (on ?? by)?.i ?? null;
}

/** The time window at `at` (0 to 1 through the range): everything before it, or only its last `trail` share. */
export const timeWindow = (at: number, trail: number): [number, number] => [trail >= 1 ? 0 : Math.max(0, at - trail), at];
