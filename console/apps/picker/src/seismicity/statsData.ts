/** Chart data for the size statistics: the frequency–magnitude distribution, its Gutenberg–Richter line and log axes. */
import type { Statistics } from "../api";

export type FmdBin = { m: number; count: number; cumulative: number };

export type FmdData = { bins: FmdBin[]; fit: { m: number; n: number }[]; mc: number | null; xMin: number; xMax: number; yMax: number };

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Events at or above m by Gutenberg–Richter, log10 N = a − b·m, sampled every 0.1 from `from` to `to`. Empty without a and b. */
export function grLine(a: number | null, b: number | null, from: number, to: number): { m: number; n: number }[] {
  if (a == null || b == null || !(to >= from)) return [];
  const out: { m: number; n: number }[] = [];
  for (let i = 0; round1(from + i * 0.1) <= round1(to); i++) {
    const m = round1(from + i * 0.1);
    out.push({ m, n: 10 ** (a - b * m) });
  }
  return out;
}

export function logCeil(v: number): number {
  return 10 ** Math.max(1, Math.ceil(Math.log10(Math.max(1, v))));
}

export function logTicks(max: number): number[] {
  const out: number[] = [];
  for (let v = 1; v <= max; v *= 10) out.push(v);
  return out;
}

export function fmdData(s: Pick<Statistics, "fmd" | "mc" | "a" | "b">): FmdData {
  const bins = s.fmd.bins.map((m, i) => ({ m: round1(m), count: s.fmd.counts[i] ?? 0, cumulative: s.fmd.cumulative[i] ?? 0 }));
  // Mc can lie outside the bins (above the largest event when few are measured): the axis still shows it.
  const xMin = Math.min(bins.length ? bins[0]!.m : 0, s.mc ?? Infinity);
  const xMax = round1(Math.max(bins.length ? bins[bins.length - 1]!.m + 0.1 : 1, s.mc != null ? s.mc + 0.1 : -Infinity));
  const yMax = logCeil(Math.max(1, ...bins.map((b) => Math.max(b.count, b.cumulative))));
  // The fit is drawn where it is supported: from Mc to the largest bin, and not below one event.
  const top = bins.length ? bins[bins.length - 1]!.m : 0;
  const fit = s.mc == null ? [] : grLine(s.a, s.b, s.mc, top).filter((p) => p.n >= 0.5);
  return { bins, fit, mc: s.mc, xMin, xMax, yMax };
}

export function magnitudeTicks(xMin: number, xMax: number): number[] {
  const step = xMax - xMin <= 3 ? 0.5 : 1;
  const out: number[] = [];
  for (let v = Math.ceil(xMin / step) * step; v <= xMax + 1e-9; v += step) out.push(round1(v));
  return out;
}

export type TypeLine = { key: string; label: string; color: string; values: number[] };

/** Per-type cumulative series in the vocabulary's order, leaving out types that never rise above zero. */
export function cumulativeLines(record: Record<string, number[]>, info: (code: string) => { color: string; name: string }, order: string[]): TypeLine[] {
  const rank = (c: string) => (order.indexOf(c) + 1 || order.length + 1);
  return Object.keys(record)
    .filter((k) => (record[k] ?? []).some((v) => v > 0))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((k) => ({ key: k, label: info(k).name, color: info(k).color, values: record[k]! }));
}

/** The magnitude types a volcano offers for statistics: its preference order, then any the service answered with. */
export function magnitudeTypes(order: string[] | undefined, answered: string | undefined): string[] {
  const out = [...(order ?? [])];
  if (answered && !out.includes(answered)) out.push(answered);
  return out;
}
