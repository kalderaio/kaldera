import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { extent, offsetAt, shifted, type Grid } from "../model/grid";
import type { Lane, Series } from "../model/spec";
import type { Binned } from "../api/data";

/** Every lane shares these margins, so one moment is at one place in all of them. */
export const LEFT = 76;
export const RIGHT = 14;
export const HEIGHT = { small: 72, medium: 116, large: 200 } as const;
export const HEADER = 25;

/** What to multiply the lanes' heights by so that they share the room: never flat, never so tall that shapes stretch. */
export function fitLanes(lanes: Pick<Lane, "height">[], room: number): number {
  const wanted = lanes.reduce((sum, l) => sum + HEIGHT[l.height], 0);
  return room > 0 && wanted > 0 ? Math.max(0.5, Math.min(2.2, (room - lanes.length * HEADER) / wanted)) : 1;
}

export const binWidth = (width: number, n: number) => Math.max(0, width - LEFT - RIGHT) / Math.max(1, n);
export const xOf = (width: number, n: number, bin: number) => LEFT + bin * binWidth(width, n);
/** A moment's place, between bins too. */
export function xAt(width: number, g: Grid, t: number): number {
  if (t <= g.edges[0]!) return LEFT;
  if (t >= g.edges[g.n]!) return width - RIGHT;
  let i = Math.min(g.n - 1, Math.floor(((t - g.edges[0]!) / (g.edges[g.n]! - g.edges[0]!)) * g.n));
  while (i > 0 && g.edges[i]! > t) i--;
  while (i < g.n - 1 && g.edges[i + 1]! <= t) i++;
  return xOf(width, g.n, i + (t - g.edges[i]!) / (g.edges[i + 1]! - g.edges[i]!));
}

export type Tick = { at: number; label: string };

/** Time labels at whole days or hours, as many as fit. */
export function timeTicks(g: Grid, width: number): Tick[] {
  const fits = Math.max(2, Math.floor((width - LEFT - RIGHT) / 84));
  const per = g.n / fits;
  const day = (t: number) => formatDateTime(t * 1000, { day: "numeric", month: "short", timeZone: g.zone });
  if (g.step === "hour") {
    const every = [1, 2, 3, 6, 12, 24, 48, 72, 120, 168].find((k) => k >= per) ?? 336;
    const out: Tick[] = [];
    for (let i = 0; i < g.n; i++) {
      const local = Math.round((g.edges[i]! + offsetAt(g.edges[i]!, g.zone)) / 3600);
      if (local % every) continue;
      out.push({ at: i, label: local % 24 ? formatDateTime(g.edges[i]! * 1000, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: g.zone }) : day(g.edges[i]!) });
    }
    return out;
  }
  const every = [1, 2, 3, 7, 14, 28, 56].find((k) => k >= per) ?? 112;
  return Array.from({ length: Math.ceil(g.n / every) }, (_, k) => ({ at: k * every, label: day(g.edges[k * every]!) }));
}

/** Round values that cover a range, about `count` of them. */
export function niceTicks(lo: number, hi: number, count: number): number[] {
  const rough = (hi - lo) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough * 0.999) ?? rough;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export type Drawn = { series: Series; unit: string; now: Float64Array; before: Float64Array | null; y: (v: number) => number; base: Float64Array | null };
export type LaneScale = { kind: Lane["scale"]; forced: boolean; ticks: { y: number; label: string }[]; drawn: Drawn[]; unit: string };

const tickText = (v: number) => (Math.abs(v) >= 1e5 || (v !== 0 && Math.abs(v) < 1e-3) ? formatNumber(v, { notation: "scientific", maximumFractionDigits: 1 }) : formatNumber(v, { maximumFractionDigits: 3 }));

/**
 * How a lane is drawn. One lane has one axis: series of different units are each drawn from their lowest to their
 * highest value, never on two axes, whose crossing would mean nothing.
 */
export function laneScale(lane: Lane, binned: Map<string, Binned>, unitOf: (s: Series) => string, words: { low: string; high: string }, H: number): LaneScale {
  const top = 6;
  const bottom = H - 6;
  const rows = lane.series.map((series) => {
    const b = binned.get(series.id);
    return { series, unit: unitOf(series), now: shifted(b?.values ?? new Float64Array(0), series.shift), before: b?.before ? shifted(b.before, series.shift) : null };
  });
  const forced = new Set(rows.map((r) => r.unit)).size > 1;
  const kind = forced ? "common" : lane.scale;
  const both = (r: (typeof rows)[number]) => (r.before ? [r.now, r.before] : [r.now]);
  const place = (lo: number, hi: number) => (v: number) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);

  if (kind === "common") {
    const drawn = rows.map((r) => {
      const [lo, hi] = extent(both(r)) ?? [0, 1];
      return { ...r, y: lo === hi ? () => (top + bottom) / 2 : place(lo, hi), base: null };
    });
    return { kind, forced, unit: "", drawn, ticks: [{ y: top, label: words.high }, { y: bottom, label: words.low }] };
  }
  if (kind === "log") {
    const [lo, hi] = extent(rows.flatMap(both), true) ?? [1, 10];
    const a = Math.floor(Math.log10(lo) + 1e-9);
    const b = Math.max(a + 1, Math.ceil(Math.log10(hi) - 1e-9));
    const line = place(a, b);
    const every = Math.ceil((b - a) / Math.max(1, Math.floor(H / 34)));
    const ticks = Array.from({ length: Math.floor((b - a) / every) + 1 }, (_, i) => a + i * every).map((p) => ({ y: line(p), label: tickText(10 ** p) }));
    return { kind, forced, unit: rows[0]?.unit ?? "", ticks, drawn: rows.map((r) => ({ ...r, y: (v: number) => (v > 0 ? line(Math.log10(v)) : NaN), base: null })) };
  }

  // Counts of single earthquake types add up, so their bars stand on each other.
  const stacks = lane.series.length > 1 && lane.series.every((s) => s.style === "bars" && s.source === lane.series[0]!.source && s.target !== "" && ["quakes", "energy"].includes(s.source) && s.shift === lane.series[0]!.shift);
  let sum: Float64Array | null = null;
  const stacked = rows.map((r) => {
    const base = stacks && sum ? sum : null;
    if (stacks) sum = Float64Array.from(r.now, (v, i) => (Number.isNaN(v) ? 0 : v) + (base?.[i] ?? 0));
    return { ...r, base };
  });
  let [lo, hi] = extent([...rows.flatMap(both), ...(sum ? [sum] : [])]) ?? [0, 1];
  if (rows.some((r) => r.series.style === "bars")) [lo, hi] = [Math.min(0, lo), Math.max(0, hi)];
  if (lo === hi) [lo, hi] = lo === 0 ? [0, 1] : [lo - Math.abs(lo) * 0.1, hi + Math.abs(hi) * 0.1];
  const y = place(lo, hi);
  return { kind, forced, unit: rows[0]?.unit ?? "", drawn: stacked.map((r) => ({ ...r, y })), ticks: niceTicks(lo, hi, Math.max(2, Math.floor(H / 38))).map((v) => ({ y: y(v), label: tickText(v) })) };
}

/** A line through the bins' middles that breaks where nothing was measured. Lone points are left to `lonePoints`. */
export function linePath(v: Float64Array, y: (v: number) => number, x: (bin: number) => number): string {
  let d = "";
  let on = false;
  for (let i = 0; i < v.length; i++) {
    const at = y(v[i]!);
    if (Number.isNaN(v[i]!) || Number.isNaN(at)) {
      on = false;
      continue;
    }
    d += `${on ? "L" : "M"}${x(i + 0.5).toFixed(1)} ${at.toFixed(1)}`;
    on = true;
  }
  return d;
}

export function lonePoints(v: Float64Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < v.length; i++) if (!Number.isNaN(v[i]!) && Number.isNaN(v[i - 1] ?? NaN) && Number.isNaN(v[i + 1] ?? NaN)) out.push(i);
  return out;
}

/** Bars as one path, with a gap between them once they are wide enough to have one. */
export function barPath(d: Drawn, x: (bin: number) => number, floor: number): string {
  const wide = x(1) - x(0);
  const gap = wide > 6 ? 2 : wide > 3 ? 1 : 0;
  const zero = d.y(0);
  let out = "";
  for (let i = 0; i < d.now.length; i++) {
    const v = d.now[i]!;
    if (!v || Number.isNaN(v)) continue;
    const from = d.base ? d.y(d.base[i]!) : Number.isNaN(zero) ? floor : Math.min(floor, zero);
    const to = d.y((d.base?.[i] ?? 0) + v);
    if (Number.isNaN(to)) continue;
    const h = Math.max(1, Math.abs(from - to));
    out += `M${(x(i) + gap / 2).toFixed(1)} ${Math.min(from, to).toFixed(1)}h${Math.max(0.6, wide - gap).toFixed(1)}v${h.toFixed(1)}h-${Math.max(0.6, wide - gap).toFixed(1)}z`;
  }
  return out;
}

/** The outline of bars, for the compared period behind them; none where the count is zero. */
export function stepPath(v: Float64Array, y: (v: number) => number, x: (bin: number) => number, floor: number): string {
  const zero = y(0);
  const ground = (Number.isNaN(zero) ? floor : Math.min(floor, zero)).toFixed(1);
  let d = "";
  let on = false;
  for (let i = 0; i < v.length; i++) {
    const at = v[i] ? y(v[i]!) : NaN;
    if (Number.isNaN(at)) {
      if (on) d += `V${ground}`;
      on = false;
      continue;
    }
    d += `${on ? "" : `M${x(i).toFixed(1)} ${ground}`}V${at.toFixed(1)}H${x(i + 1).toFixed(1)}`;
    on = true;
  }
  return on ? `${d}V${ground}` : d;
}
