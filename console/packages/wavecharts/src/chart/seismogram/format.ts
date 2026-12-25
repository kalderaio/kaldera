/** Keys for chart data, trace extents, and amplitudes in physical units. */
import { type TraceView } from "../../envelope";
import { traceExtent } from "../../scale";
import type { SeismoTrack } from "./types";

/** The worker key of a stream's raw samples (shared by every seismogram on the page). */
export function dataKey(sid: string): string {
  return `seis|${sid}`;
}

export function extentOf(v: TraceView | undefined): { centre: number; half: number } | null {
  if (!v || v.kind === "empty") return null;
  if (v.kind === "minmax") return traceExtent(v.min, v.max);
  const ys = v.y.filter((y) => y === y);
  return traceExtent(ys, ys);
}

/** A value in physical units when the gain is known ("1.23 µm/s"), else counts. */
export function formatAmp(v: number, t: Pick<SeismoTrack, "gain" | "gainUnit">): string {
  if (t.gain && t.gain > 0 && t.gainUnit) {
    const u = t.gainUnit.toUpperCase();
    const x = v / t.gain;
    const base = u === "M/S" ? "m/s" : u === "M/S**2" || u === "M/S2" ? "m/s²" : u === "M" ? "m" : u.toLowerCase();
    const ax = Math.abs(x);
    const [mul, prefix] = ax === 0 ? [1, ""] : ax < 1e-6 ? [1e9, "n"] : ax < 1e-3 ? [1e6, "µ"] : ax < 1 ? [1e3, "m"] : [1, ""];
    return `${(x * mul).toPrecision(3)} ${prefix}${base}`;
  }
  const a = Math.abs(v);
  return `${a >= 1e6 ? (v / 1e6).toPrecision(3) + "M" : a >= 1e4 ? (v / 1e3).toPrecision(3) + "k" : Math.round(v)} cts`;
}
