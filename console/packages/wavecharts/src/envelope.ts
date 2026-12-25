/**
 * View queries: the per-pixel picture of one stream for a time range.
 *
 * "minmax": one min and one max per pixel column; NaN where the column has no data (a gap, drawn as a break).
 * "points": when a column holds fewer than two samples, the true samples instead, as column positions and
 * values, with NaN separating runs that are not contiguous.
 */
import { Segment } from "./pyramid";

export type ViewRange = { t0: number; t1: number; width: number };

export type TraceView =
  | { kind: "minmax"; min: Float32Array; max: Float32Array }
  | { kind: "points"; x: Float32Array; y: Float32Array }
  | { kind: "empty" };

const scratch = new Float64Array(2);

/** Fewer than this many elements per column draws the samples themselves. */
export const POINTS_BELOW = 2;

export function queryView(segments: readonly Segment[], v: ViewRange): TraceView {
  const width = Math.max(1, Math.floor(v.width));
  const span = v.t1 - v.t0;
  if (!(span > 0) || segments.length === 0) return { kind: "empty" };
  const dt = span / width;
  const visible = segments.filter((s) => s.endMs > v.t0 && s.startMs < v.t1 && s.length > 0);
  if (visible.length === 0) return { kind: "empty" };
  const finest = visible.reduce((m, s) => Math.min(m, s.stepMs), Infinity);
  if (dt / finest < POINTS_BELOW && visible.every((s) => s.raw)) return pointsView(visible, v, dt);

  const min = new Float32Array(width).fill(NaN);
  const max = new Float32Array(width).fill(NaN);
  for (const s of visible) {
    const c0 = Math.max(0, Math.floor((s.startMs - v.t0) / dt));
    const c1 = Math.min(width, Math.ceil((s.endMs - v.t0) / dt));
    s.fillColumns(v.t0, dt, c0, c1, min, max);
  }
  return { kind: "minmax", min, max };
}

function pointsView(segs: Segment[], v: ViewRange, dt: number): TraceView {
  const xs: number[] = [];
  const ys: number[] = [];
  const sorted = [...segs].sort((a, b) => a.startMs - b.startMs);
  for (const s of sorted) {
    // One sample beyond each edge, so the line runs off the plot rather than stopping short of it.
    const a = Math.max(0, Math.floor((v.t0 - s.startMs) / s.stepMs) - 1);
    const b = Math.min(s.length, Math.ceil((v.t1 - s.startMs) / s.stepMs) + 1);
    if (a >= b) continue;
    if (xs.length > 0) {
      xs.push(NaN);
      ys.push(NaN);
    }
    const vals = s.values().min;
    for (let i = a; i < b; i++) {
      xs.push((s.startMs + i * s.stepMs - v.t0) / dt);
      ys.push(vals[i]!);
    }
  }
  if (xs.length === 0) return { kind: "empty" };
  return { kind: "points", x: Float32Array.from(xs), y: Float32Array.from(ys) };
}

/** The min and max of a stream over [t0, t1) (for amplitude scaling), or null when it has no data there. */
export function rangeExtent(segments: readonly Segment[], t0: number, t1: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of segments) {
    if (s.endMs <= t0 || s.startMs >= t1) continue;
    const a = Math.max(0, Math.floor((t0 - s.startMs) / s.stepMs));
    const b = Math.min(s.length, Math.ceil((t1 - s.startMs) / s.stepMs));
    if (a >= b) continue;
    s.rangeMinMax(a, b, scratch);
    if (scratch[0]! < lo) lo = scratch[0]!;
    if (scratch[1]! > hi) hi = scratch[1]!;
  }
  return lo <= hi ? [lo, hi] : null;
}
