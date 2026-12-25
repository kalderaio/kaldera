/** Scales, colours and paths shared by the noise charts: log period on x, dB rel. 1 (m/s²)²/Hz on y. */
import { useEffect, useRef, useState } from "react";
import type { NoiseGrid } from "@openkaldera/sdk";

// A perceptual sequential scale (dark indigo → teal → yellow), as the waveform spectrograms use.
const SEQ: [number, number, number][] = [
  [13, 8, 47], [45, 22, 112], [59, 82, 160], [38, 130, 166], [31, 168, 150],
  [84, 197, 104], [168, 219, 52], [232, 226, 40], [253, 245, 170],
];
// A diverging scale for departures from a median: blue below, neutral grey, orange above.
const DIV: [number, number, number][] = [
  [33, 102, 172], [103, 169, 207], [190, 200, 210], [244, 165, 96], [178, 24, 43],
];

function ramp(stops: [number, number, number][], x: number): [number, number, number] {
  const t = Math.min(1, Math.max(0, x)) * (stops.length - 1);
  const a = Math.floor(t);
  const b = Math.min(stops.length - 1, a + 1);
  const f = t - a;
  return [0, 1, 2].map((c) => Math.round(stops[a]![c]! + (stops[b]![c]! - stops[a]![c]!) * f)) as [number, number, number];
}

export const sequential = (x: number) => ramp(SEQ, x);
export const diverging = (x: number) => ramp(DIV, x);
export const rgb = (c: [number, number, number]) => `rgb(${c[0]},${c[1]},${c[2]})`;

/** The grid indices where any of the series has a value, widened to whole decades within the grid. */
export function periodRange(periods: number[], series: NoiseGrid[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series)
    s.forEach((v, i) => {
      if (v === null) return;
      lo = Math.min(lo, i);
      hi = Math.max(hi, i);
    });
  if (!Number.isFinite(lo)) return null;
  return [periods[lo]!, periods[hi]!];
}

export type LogX = { x: (p: number) => number; inv: (px: number) => number };

export function logX(range: [number, number], left: number, width: number): LogX {
  const [a, b] = range;
  const span = Math.log(b / a) || 1;
  return { x: (p) => left + (Math.log(p / a) / span) * width, inv: (px) => a * Math.exp(((px - left) / width) * span) };
}

/** Decade ticks within the range (0.01, 0.1, 1, 10, 100 s). */
export function decadeTicks(range: [number, number]): number[] {
  const out: number[] = [];
  for (let k = Math.ceil(Math.log10(range[0]) - 1e-9); k <= Math.floor(Math.log10(range[1]) + 1e-9); k++) out.push(10 ** k);
  return out;
}

/** "0.1", "1", "10" seconds. */
export function periodText(p: number): string {
  if (p >= 1) return String(Math.round(p * 10) / 10);
  return String(Number(p.toPrecision(2)));
}

/** An SVG path through a grid series; null values break the line. */
export function gridPath(periods: number[], values: NoiseGrid, x: (p: number) => number, y: (db: number) => number, range: [number, number]): string {
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    const p = periods[i]!;
    if (v === null || p < range[0] * 0.999 || p > range[1] * 1.001) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(p).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The index of the grid period nearest to p (in log period). */
export function nearestIndex(periods: number[], p: number): number {
  let best = 0;
  for (let i = 1; i < periods.length; i++) if (Math.abs(Math.log(periods[i]! / p)) < Math.abs(Math.log(periods[best]! / p))) best = i;
  return best;
}

/** The element's content width, following resizes. */
export function useWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const v = Math.floor(el.getBoundingClientRect().width);
      if (v > 0) setW(v);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** The SEED channel of a SID (FDSN:XX_ST01_00_H_H_Z → 00.HHZ) and its station code. */
export function channelOf(sid: string): { station: string; channel: string; code: string } {
  const p = sid.replace(/^FDSN:/, "").split("_");
  const channel = (p[3] ?? "") + (p[4] ?? "") + (p[5] ?? "");
  return { station: p[1] ?? "", channel, code: `${p[0]}.${p[1]}.${p[2] ? `${p[2]}.` : ""}${channel}` };
}
