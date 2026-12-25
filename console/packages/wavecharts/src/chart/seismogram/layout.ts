/** Geometry: the plot area, track positions, and time to pixels and back. */
import type { Seismogram } from "./Seismogram";
import { AXIS_H, GAP, GUTTER, RIGHT } from "./types";

export function layout(c: Seismogram) {
  const W = c.zr.getWidth() ?? 0;
  const H = c.zr.getHeight() ?? 0;
  const left = GUTTER;
  const width = Math.max(10, W - GUTTER - RIGHT);
  const top = AXIS_H;
  const n = Math.max(1, c.tracks.length);
  const th = Math.max(20, (H - top - 4 - GAP * (n - 1)) / n);
  return { W, H, left, width, top, th, bottom: top + n * th + GAP * (n - 1) };
}

export function trackY(_c: Seismogram, i: number, l: { top: number; th: number }): number {
  return l.top + i * (l.th + GAP);
}

export function xToTime(c: Seismogram, x: number): number {
  const l = layout(c);
  return c.t0 + ((x - l.left) / l.width) * (c.t1 - c.t0);
}

export function timeToX(c: Seismogram, t: number, l = layout(c)): number {
  return l.left + ((t - c.t0) / (c.t1 - c.t0)) * l.width;
}

export function trackAt(c: Seismogram, y: number): number {
  const l = layout(c);
  if (y < l.top || y > l.bottom) return -1;
  const i = Math.floor((y - l.top) / (l.th + GAP));
  return i >= 0 && i < c.tracks.length ? i : -1;
}

/** The plot area: where tracks are drawn, in CSS pixels. */
export type Layout = ReturnType<typeof layout>;
