/**
 * Screen-space layout for GeoMap: distant places (edge markers), label placement, and the zoom and pan transform.
 */

export type XY = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceM(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const COMPASS8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Compass8 = (typeof COMPASS8)[number];

export function bearingDeg(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function compass8(deg: number): Compass8 {
  return COMPASS8[Math.round(deg / 45) % 8]!;
}

/**
 * Splits places into the monitoring network (fitted in view) and distant ones (edge markers). The core is every
 * volcano, station and post; anything else (an office in the city) is distant when it lies more than `factor`
 * times the core's radius from the core's centre. With fewer than two core places, nothing is distant.
 */
export function splitDistant<P extends { id: string; kind: string; lon: number; lat: number }>(points: P[], factor = 1.8): { core: P[]; distant: P[] } {
  const core = points.filter((p) => p.kind === "volcano" || p.kind === "station" || p.kind === "post");
  if (core.length < 2) return { core: points, distant: [] };
  const c = { lon: core.reduce((s, p) => s + p.lon, 0) / core.length, lat: core.reduce((s, p) => s + p.lat, 0) / core.length };
  const radius = Math.max(500, ...core.map((p) => distanceM(c, p)));
  const distant = points.filter((p) => !core.includes(p) && distanceM(c, p) > factor * radius);
  return { core: points.filter((p) => !distant.includes(p)), distant };
}

/** Where a ray from the view centre towards `p` meets the viewport inset by `inset`. */
export function edgePoint(center: XY, p: XY, width: number, height: number, inset: number): XY {
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const tx = dx > 0 ? (width - inset - center.x) / dx : dx < 0 ? (inset - center.x) / dx : Infinity;
  const ty = dy > 0 ? (height - inset - center.y) / dy : dy < 0 ? (inset - center.y) / dy : Infinity;
  const t = Math.min(tx, ty);
  return { x: center.x + dx * t, y: center.y + dy * t };
}

export function inside(p: XY, width: number, height: number, inset = 0): boolean {
  return p.x >= inset && p.x <= width - inset && p.y >= inset && p.y <= height - inset;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export type LabelPlacement = { x: number; y: number; anchor: "start" | "middle" | "end"; leader: boolean; box: Rect } | null;

/** Whether a box overlaps any of the others (to drop furniture, such as tick labels, under a place label). */
export function overlapsAny(box: Rect, others: Rect[]): boolean {
  return others.some((o) => overlaps(o, box));
}

/**
 * Greedy label placement: 8 positions around the point, then 8 farther out with a leader line, else hidden. Placed
 * labels, markers and `obstacles` block; labels stay inside the viewport. `scale` is viewBox units per CSS pixel.
 * Items are placed in the order given, so put the most important first.
 */
export function placeLabels(
  items: { id: string; x: number; y: number; text: string }[],
  width: number,
  height: number,
  opts: { charW?: number; h?: number; marker?: number; scale?: number; obstacles?: Rect[] } = {},
): Map<string, LabelPlacement> {
  const u = opts.scale ?? 1;
  const charW = (opts.charW ?? 6.8) * u;
  const lh = (opts.h ?? 15) * u;
  const mk = (opts.marker ?? 11) * u;
  const placed: Rect[] = [...(opts.obstacles ?? []), ...items.map((p) => ({ x: p.x - mk, y: p.y - mk, w: mk * 2, h: mk * 2 }))];
  const out = new Map<string, LabelPlacement>();
  for (const p of items) {
    const w = p.text.length * charW + 4 * u;
    let chosen: LabelPlacement = null;
    for (const [ring, leader] of [
      [15 * u, false],
      [34 * u, true],
    ] as const) {
      const cands: { x: number; y: number; anchor: "start" | "middle" | "end" }[] = [
        { x: p.x + ring, y: p.y + 4 * u, anchor: "start" },
        { x: p.x - ring, y: p.y + 4 * u, anchor: "end" },
        { x: p.x, y: p.y - ring + 2 * u, anchor: "middle" },
        { x: p.x, y: p.y + ring + 8 * u, anchor: "middle" },
        { x: p.x + ring * 0.8, y: p.y - ring * 0.6, anchor: "start" },
        { x: p.x - ring * 0.8, y: p.y - ring * 0.6, anchor: "end" },
        { x: p.x + ring * 0.8, y: p.y + ring * 0.8 + 6 * u, anchor: "start" },
        { x: p.x - ring * 0.8, y: p.y + ring * 0.8 + 6 * u, anchor: "end" },
      ];
      for (const c of cands) {
        const left = c.anchor === "start" ? c.x : c.anchor === "end" ? c.x - w : c.x - w / 2;
        const box = { x: left, y: c.y - lh + 3 * u, w, h: lh };
        if (box.x < 2 || box.y < 2 || box.x + box.w > width - 2 || box.y + box.h > height - 2) continue;
        if (placed.some((o) => overlaps(o, box))) continue;
        placed.push(box);
        chosen = { ...c, leader, box };
        break;
      }
      if (chosen) break;
    }
    out.set(p.id, chosen);
  }
  return out;
}

export type View = { k: number; tx: number; ty: number };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

/** Screen position of a base (fitted) position under a zoom and pan about the viewport centre. */
export function toScreen(p: XY, v: View, width: number, height: number): XY {
  return { x: (p.x - width / 2) * v.k + width / 2 + v.tx, y: (p.y - height / 2) * v.k + height / 2 + v.ty };
}

/** Zooms by `factor` keeping the point `at` (screen) fixed; clamps zoom to [MIN_ZOOM, MAX_ZOOM]. */
export function zoomAt(v: View, factor: number, at: XY, width: number, height: number): View {
  const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.k * factor));
  const f = k / v.k;
  // Keep `at` fixed: at = (b - c)·k + c + t  ⇒  t' = at − (at − c − t)·f − c
  const cx = width / 2;
  const cy = height / 2;
  const view = { k, tx: at.x - (at.x - cx - v.tx) * f - cx, ty: at.y - (at.y - cy - v.ty) * f - cy };
  return k === MIN_ZOOM ? { k, tx: 0, ty: 0 } : view;
}
