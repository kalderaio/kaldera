/** Geometry: the drum area, rows, and time to row and column and back. */
import type { Helicorder } from "./Helicorder";
import { AXIS_H, BOTTOM, GUTTER, RIGHT } from "./options";

export function layout(c: Helicorder) {
  const W = c.zr.getWidth() ?? 0;
  const H = c.zr.getHeight() ?? 0;
  const n = Math.max(1, c.rows.length);
  const width = Math.max(10, W - GUTTER - RIGHT);
  const rh = Math.max(4, (H - AXIS_H - BOTTOM) / n);
  return { W, H, left: GUTTER, width, top: AXIS_H, rh, bottom: AXIS_H + n * rh };
}

export function rowY(_c: Helicorder, i: number, l: { top: number; rh: number }): number {
  return l.top + i * l.rh;
}

export function timeToXY(c: Helicorder, t: number, l = layout(c)): { x: number; row: number } | null {
  const i = c.rows.findIndex((r) => t >= r.start && t < r.end);
  if (i < 0) return null;
  const r = c.rows[i]!;
  return { x: l.left + ((t - r.start) / (r.end - r.start)) * l.width, row: i };
}

export function xyToTime(c: Helicorder, x: number, y: number, l = layout(c)): number | null {
  const i = Math.floor((y - l.top) / l.rh);
  const r = c.rows[i];
  if (!r || x < l.left || x > l.left + l.width) return null;
  return r.start + ((x - l.left) / l.width) * (r.end - r.start);
}

export function columnCount(c: Helicorder): number {
  return Math.max(16, Math.round(layout(c).width * (c.opts.devicePixelRatio ?? (window.devicePixelRatio || 1))));
}

/** The drum area: where rows are drawn, in CSS pixels. */
export type Layout = ReturnType<typeof layout>;
