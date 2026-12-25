import type { Baseline, CameraBody, DomeCamera, Profile, Roi } from "./api";

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** A region from two corners of a drag, inside the image. */
export function rectFromDrag(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number; w: number; h: number } {
  const x0 = clamp01(Math.min(a.x, b.x));
  const y0 = clamp01(Math.min(a.y, b.y));
  return { x: r4(x0), y: r4(y0), w: r4(clamp01(Math.max(a.x, b.x)) - x0), h: r4(clamp01(Math.max(a.y, b.y)) - y0) };
}

/** A region moved by (dx, dy), kept whole inside the image. */
export function moveRect<T extends { x: number; y: number; w: number; h: number }>(r: T, dx: number, dy: number): T {
  return { ...r, x: r4(Math.max(0, Math.min(1 - r.w, r.x + dx))), y: r4(Math.max(0, Math.min(1 - r.h, r.y + dy))) };
}

/** A region resized from its bottom-right corner, at least 1% each way and inside the image. */
export function resizeRect<T extends { x: number; y: number; w: number; h: number }>(r: T, dw: number, dh: number): T {
  return { ...r, w: r4(Math.max(0.01, Math.min(1 - r.x, r.w + dw))), h: r4(Math.max(0.01, Math.min(1 - r.y, r.h + dh))) };
}

export type BaseHandle = "start" | "end" | "line";

/** The baseline with one end (or the whole line) moved, inside the image. */
export function moveBaseline(b: Baseline, handle: BaseHandle, dx: number, dy: number): Baseline {
  if (handle === "start") return { ...b, x0: r4(clamp01(b.x0 + dx)), y0: r4(clamp01(b.y0 + dy)) };
  if (handle === "end") return { ...b, x1: r4(clamp01(b.x1 + dx)), y1: r4(clamp01(b.y1 + dy)) };
  const ddx = Math.max(-Math.min(b.x0, b.x1), Math.min(1 - Math.max(b.x0, b.x1), dx));
  const ddy = Math.max(-Math.min(b.y0, b.y1), Math.min(1 - Math.max(b.y0, b.y1), dy));
  return { ...b, x0: r4(b.x0 + ddx), x1: r4(b.x1 + ddx), y0: r4(b.y0 + ddy), y1: r4(b.y1 + ddy) };
}

/** The step an arrow key moves by: a tenth of a percent, a percent with Shift. */
export function keyStep(key: string, shift: boolean): { dx: number; dy: number } | null {
  const s = shift ? 0.01 : 0.001;
  return { ArrowLeft: { dx: -s, dy: 0 }, ArrowRight: { dx: s, dy: 0 }, ArrowUp: { dx: 0, dy: -s }, ArrowDown: { dx: 0, dy: s } }[key] ?? null;
}

export type Problem = "baselineShort" | "baselineSteep" | "roiSmall" | "roiOutside" | "roiId" | "roiDuplicate" | "roiMany";

/** What the service would refuse, checked before sending. */
export function problems(b: CameraBody): Problem[] {
  const out = new Set<Problem>();
  const bl = b.baseline;
  if (bl) {
    if (Math.abs(bl.x1 - bl.x0) < 0.05) out.add("baselineShort");
    if (Math.abs(bl.y1 - bl.y0) > Math.abs(bl.x1 - bl.x0)) out.add("baselineSteep");
  }
  if (b.rois.length > 12) out.add("roiMany");
  const ids = new Set<string>();
  for (const r of b.rois) {
    if (r.w < 0.01 || r.h < 0.01) out.add("roiSmall");
    if (r.x < 0 || r.y < 0 || r.x + r.w > 1.0001 || r.y + r.h > 1.0001) out.add("roiOutside");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(r.id)) out.add("roiId");
    if (ids.has(r.id)) out.add("roiDuplicate");
    ids.add(r.id);
  }
  return [...out];
}

export function bodyOf(c: DomeCamera): CameraBody {
  const { volcano, label, kind, enabled, baseline, sky, distance_m, hfov_deg, rois, levels, profile_every_min, link_window_s } = c;
  return structuredClone({ volcano, label, kind, enabled, baseline, sky, distance_m, hfov_deg, rois, levels, profile_every_min, link_window_s });
}

/** A new camera's settings with the service's defaults. */
export function newBody(volcano: string, label: string, thermal: boolean): CameraBody {
  return {
    volcano,
    label,
    kind: thermal ? "thermal" : "visible",
    enabled: true,
    baseline: { x0: 0.25, y0: 0.7, x1: 0.75, y1: 0.7, search: 0.4 },
    sky: thermal ? "dark" : "bright",
    distance_m: 5000,
    hfov_deg: 45,
    rois: [],
    levels: { change: 25, min_changed: 0.004, glow: 200, min_hot_px: 20 },
    profile_every_min: 10,
    link_window_s: 60,
  };
}

export function nextRoiId(rois: Roi[]): string {
  for (let i = 1; ; i++) if (!rois.some((r) => r.id === `r${i}`)) return `r${i}`;
}

/**
 * A profile's outline as image fractions, the inverse of how the service measured it: x_m runs along the baseline
 * from its middle, h_m straight up, both at distance_m and hfov_deg on an image of width × height pixels.
 */
export function outline(p: Pick<Profile, "x_m" | "h_m">, b: Baseline, distance_m: number, hfov_deg: number, width: number, height: number): { x: number; y: number }[] {
  if (!p.x_m || !p.h_m || width < 2 || height < 2) return [];
  const mpp = (2 * distance_m * Math.tan((hfov_deg * Math.PI) / 360)) / width;
  const xa = b.x0 * (width - 1);
  const ya = b.y0 * (height - 1);
  const xb = b.x1 * (width - 1);
  const yb = b.y1 * (height - 1);
  const len = Math.hypot(xb - xa, yb - ya) * mpp;
  if (!(len > 0)) return [];
  return p.x_m.map((x, i) => {
    const t = 0.5 + x / len;
    const px = xa + t * (xb - xa);
    const py = ya + t * (yb - ya) - (p.h_m![i] ?? 0) / mpp;
    return { x: px / (width - 1), y: py / (height - 1) };
  });
}

/** Old to new: pale to the accent's full strength, as an opacity. */
export const ageOpacity = (i: number, n: number) => (n <= 1 ? 1 : 0.2 + (0.8 * i) / (n - 1));

export function hourSpan(hours: number, now: number): { from: string; to: string } {
  const to = Math.ceil(now / 3_600_000) * 3_600_000;
  return { from: new Date(to - hours * 3_600_000).toISOString(), to: new Date(to).toISOString() };
}

/** Round axis ticks between lo and hi. */
export function ticks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
