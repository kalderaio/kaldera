/** The filter bank's bands: the volcano's SSAM range (log-spaced), else a sensible log-spaced set, or the analyst's own. */
import { parseFilter } from "@openkaldera/wavecharts";
import type { Volcano } from "../../api";

export type Band = [number, number];

const nice = (v: number) => Number(v.toPrecision(2));

/** n bands log-spaced from lo to hi Hz, each an octave-ish slice, capped below Nyquist when the rate is known. */
export function logBands(lo: number, hi: number, n: number, rate?: number): Band[] {
  const top = rate ? Math.min(hi, rate * 0.45) : hi;
  if (!(lo > 0 && top > lo && n >= 1)) return [];
  const r = Math.log(top / lo) / n;
  return Array.from({ length: n }, (_, i) => [nice(lo * Math.exp(r * i)), nice(lo * Math.exp(r * (i + 1)))] as Band).filter(([a, b]) => b > a);
}

export const MAX_BANDS = 8;

/** The default bands: up to six across the volcano's SSAM range, else 0.5 to 20 Hz. */
export function defaultBands(v: Volcano | null, rate?: number): Band[] {
  const s = v?.spectral?.ssam;
  if (s && s.high_hz > s.low_hz) return logBands(Math.max(0.1, s.low_hz), s.high_hz, Math.min(6, Math.max(3, Math.round(s.bands / 3))), rate);
  return logBands(0.5, 20, 6, rate);
}

/** "1-2, 2-4, 4-8" (Hz) as bands; null when any is not a band. */
export function parseBands(text: string): Band[] | null {
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_BANDS) return null;
  const out: Band[] = [];
  for (const p of parts) {
    const m = /^(\d*\.?\d+)\s*[-–]\s*(\d*\.?\d+)$/.exec(p);
    if (!m) return null;
    const b: Band = [Number(m[1]), Number(m[2])];
    if (!parseFilter(`bp:${b[0]}:${b[1]}`)) return null;
    out.push(b);
  }
  return out;
}

export const formatBands = (bs: Band[]) => bs.map(([a, b]) => `${a}-${b}`).join(", ");
export const bandFilter = ([a, b]: Band) => `bp:${a}:${b}`;
