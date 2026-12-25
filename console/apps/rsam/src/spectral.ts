import { formatNumber } from "@openkaldera/app-sdk";
import type { SeriesColumns, StreamInfo } from "@openkaldera/sdk";
import type { rsamMessages } from "./messages";

type T = (key: keyof typeof rsamMessages.en, values?: Record<string, string | number>) => string;

export const BAND_COUNT = 16;
export const DEFAULT_LOW_HZ = 0.25;
export const DEFAULT_HIGH_HZ = 25;
/** Frequency Index and DSAR are stored as integers times this, unless the stream's gain says otherwise. */
export const DEFAULT_SCALE = 1000;

export type Band = { lo: number; hi: number };

export type StationStreams = {
  network: string;
  station: string;
  rsam: StreamInfo | null;
  raw: StreamInfo | null;
  bands: (StreamInfo | null)[];
  fi: StreamInfo | null;
  dsar: StreamInfo | null;
  /** Reduced displacement from the asl service: body- and surface-wave forms. */
  drBody: StreamInfo | null;
  drSurface: StreamInfo | null;
};

/** SSAM band of a channel: UX0…UXF, lowest band first. */
export function bandIndex(channel: string): number | null {
  const m = /^UX([0-9A-F])$/.exec(channel);
  return m ? parseInt(m[1]!, 16) : null;
}

export function stationStreams(streams: StreamInfo[]): StationStreams[] {
  const by = new Map<string, StationStreams>();
  const get = (s: StreamInfo) => {
    const k = `${s.network}.${s.station}`;
    let v = by.get(k);
    if (!v) by.set(k, (v = { network: s.network, station: s.station, rsam: null, raw: null, bands: Array(BAND_COUNT).fill(null), fi: null, dsar: null, drBody: null, drSurface: null }));
    return v;
  };
  for (const s of streams) {
    if (s.location === "RS" && s.channel === "UXZ") get(s).rsam = s;
    else if (s.location === "FI" && s.channel === "UXZ") get(s).fi = s;
    else if (s.location === "DS" && s.channel === "UXZ") get(s).dsar = s;
    else if (s.location === "DR" && s.channel === "UXB") get(s).drBody = s;
    else if (s.location === "DR" && s.channel === "UXS") get(s).drSurface = s;
    else if (s.location === "SS") {
      const i = bandIndex(s.channel);
      if (i !== null && i < BAND_COUNT) get(s).bands[i] = s;
    }
  }
  for (const v of by.values()) {
    const vertical = streams.filter((s) => s.network === v.network && s.station === v.station && s.kind === "waveform" && /^[A-Z]HZ$/.test(s.channel));
    v.raw = vertical.find((s) => s.channel === "HHZ") ?? vertical[0] ?? null;
  }
  return [...by.values()].sort((a, b) => a.station.localeCompare(b.station) || a.network.localeCompare(b.network));
}

export function hasSpectral(s: StationStreams): boolean {
  return s.fi !== null || s.dsar !== null || s.bands.some((b) => b !== null);
}

export function defaultBands(n = BAND_COUNT, lo = DEFAULT_LOW_HZ, hi = DEFAULT_HIGH_HZ): Band[] {
  const r = Math.log(hi / lo) / n;
  return Array.from({ length: n }, (_, i) => ({ lo: lo * Math.exp(r * i), hi: lo * Math.exp(r * (i + 1)) }));
}

/** A band's edges from its stream's description, e.g. "SSAM 0.25–0.33 Hz". */
export function bandFromText(text: string): Band | null {
  const m = /(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*Hz/i.exec(text);
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  return lo > 0 && hi > lo ? { lo, hi } : null;
}

export function bandEdges(bands: (StreamInfo | null)[]): Band[] {
  const fallback = defaultBands(bands.length || BAND_COUNT);
  return fallback.map((d, i) => (bands[i] ? bandFromText(bands[i]!.sensor) : null) ?? d);
}

/** The fixed-point scale of a ratio stream: its stated gain (counts per unit), else 1000. */
export function scaleOf(s: Pick<StreamInfo, "gain"> | null): number {
  return s?.gain && s.gain > 0 ? s.gain : DEFAULT_SCALE;
}

export function unscale(c: SeriesColumns, scale: number): SeriesColumns {
  if (scale === 1) return c;
  return { ...c, min: c.min.map((v) => v / scale), max: c.max.map((v) => v / scale) };
}

/**
 * One value per pixel column over [start, end) (seconds): the maximum of the samples that cover the column.
 * A sample covers `step` seconds from its time. Columns no sample covers are NaN, a gap.
 */
export function toPixelColumns(c: Pick<SeriesColumns, "t" | "max">, start: number, end: number, cols: number, step: number): Float32Array {
  const out = new Float32Array(Math.max(0, cols)).fill(NaN);
  const span = end - start;
  if (cols <= 0 || span <= 0) return out;
  for (let i = 0; i < c.t.length; i++) {
    const t = c.t[i]!;
    const v = c.max[i]!;
    if (t + step <= start || t >= end || !Number.isFinite(v)) continue;
    const a = Math.max(0, Math.floor(((t - start) / span) * cols));
    const b = Math.min(cols, Math.max(a + 1, Math.ceil(((t + step - start) / span) * cols)));
    for (let k = a; k < b; k++) if (!(out[k]! >= v)) out[k] = v;
  }
  return out;
}

/** The seconds one point covers: the sample period, or the server's bucket when it decimated. */
export function pointStep(sampleRate: number, decimated: boolean, start: number, end: number, maxPoints: number): number {
  const period = sampleRate > 0 ? 1 / sampleRate : 60;
  return decimated ? Math.max(period, (end - start) / maxPoints) : period;
}

/** Colour limits in log10 amplitude: the 2nd and 99.5th percentiles of the positive values. */
export function logLimits(grid: ArrayLike<number>[]): { lo: number; hi: number } | null {
  const logs: number[] = [];
  for (const row of grid) for (let i = 0; i < row.length; i++) if (row[i]! > 0) logs.push(Math.log10(row[i]!));
  if (logs.length === 0) return null;
  logs.sort((a, b) => a - b);
  const q = (p: number) => logs[Math.min(logs.length - 1, Math.max(0, Math.round(p * (logs.length - 1))))]!;
  const lo = q(0.02);
  const hi = q(0.995);
  return hi > lo ? { lo, hi } : { lo: lo - 0.5, hi: lo + 0.5 };
}

/** Index 0…255 into the colour map for an amplitude, or -1 for a gap. Zero and below take the lowest colour. */
export function colourIndex(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return -1;
  if (v <= 0) return 0;
  const x = (Math.log10(v) - lo) / (hi - lo);
  return Math.max(0, Math.min(255, Math.round(x * 255)));
}

// Viridis: perceptually uniform and ordered in lightness, so it reads in both themes and for colour-blind users.
const STOPS: [number, number, number][] = [
  [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
  [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37],
];
export const COLOURMAP: Uint8ClampedArray = (() => {
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * (STOPS.length - 1);
    const a = Math.floor(x);
    const b = Math.min(STOPS.length - 1, a + 1);
    const f = x - a;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = STOPS[a]![c]! + (STOPS[b]![c]! - STOPS[a]![c]!) * f;
  }
  return out;
})();

export function colourCss(i: number): string {
  return `rgb(${COLOURMAP[i * 3]}, ${COLOURMAP[i * 3 + 1]}, ${COLOURMAP[i * 3 + 2]})`;
}

/** A trend as drawn: times (s), a value per point (the bucket midpoint when decimated), and gaps as null. */
export type Trend = { t: number[]; v: (number | null)[]; lo: (number | null)[]; hi: (number | null)[] };

export function toTrend(c: SeriesColumns | null): Trend {
  const out: Trend = { t: [], v: [], lo: [], hi: [] };
  if (!c) return out;
  const gaps = [...c.gaps].sort((a, b) => a.start - b.start);
  let g = 0;
  for (let i = 0; i < c.t.length; i++) {
    const t = c.t[i]!;
    while (g < gaps.length && gaps[g]!.start <= t) {
      out.t.push(gaps[g]!.start);
      out.v.push(null);
      out.lo.push(null);
      out.hi.push(null);
      g++;
    }
    out.t.push(t);
    out.v.push((c.min[i]! + c.max[i]!) / 2);
    out.lo.push(c.min[i]!);
    out.hi.push(c.max[i]!);
  }
  return out;
}

/** Trailing rolling median over `windowSec`; null where the point itself is a gap. */
export function rollingMedian(t: number[], v: (number | null)[], windowSec: number): (number | null)[] {
  const out: (number | null)[] = new Array(v.length).fill(null);
  const sorted: number[] = [];
  const insert = (x: number) => sorted.splice(lowerBound(sorted, x), 0, x);
  const remove = (x: number) => sorted.splice(lowerBound(sorted, x), 1);
  let tail = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x != null) insert(x);
    while (t[tail]! <= t[i]! - windowSec) {
      const y = v[tail];
      if (y != null) remove(y);
      tail++;
    }
    if (x != null) out[i] = median(sorted);
  }
  return out;
}

function lowerBound(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m]! < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function median(sorted: number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  return n % 2 ? sorted[n >> 1]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

export function medianOf(values: (number | null)[]): number | null {
  return median(values.filter((x): x is number => x != null && Number.isFinite(x)).sort((a, b) => a - b));
}

export function recentMedian(trend: Trend, windowSec: number): number | null {
  const n = trend.t.length;
  if (n === 0) return null;
  const from = trend.t[n - 1]! - windowSec;
  return medianOf(trend.v.filter((_, i) => trend.t[i]! >= from));
}

export type VerdictPart =
  | { key: "fiNone" }
  | { key: "fiAbove" | "fiBelow" | "fiNear"; now: number; base: number; diff: number }
  | { key: "dsarNone" }
  | { key: "dsarRatio"; now: number; base: number; ratio: number }
  | { key: "dsarNear"; now: number; base: number };

/** FI is a log ratio, so it moves by differences; within 0.05 of its median it is near. */
export const FI_NEAR = 0.05;
/** DSAR is a ratio, so it moves by factors; within 10% of its median it is near. */
export const DSAR_NEAR = 0.1;

export function fiVerdict(now: number | null, base: number | null): VerdictPart {
  if (now === null || base === null) return { key: "fiNone" };
  const diff = now - base;
  return { key: Math.abs(diff) < FI_NEAR ? "fiNear" : diff > 0 ? "fiAbove" : "fiBelow", now, base, diff: Math.abs(diff) };
}

export function dsarVerdict(now: number | null, base: number | null): VerdictPart {
  if (now === null || base === null || base <= 0) return { key: "dsarNone" };
  const ratio = now / base;
  return Math.abs(ratio - 1) < DSAR_NEAR ? { key: "dsarNear", now, base } : { key: "dsarRatio", now, base, ratio };
}

export function verdictText(t: T, p: VerdictPart): string {
  const n = (v: number) => formatNumber(v, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  switch (p.key) {
    case "fiNone":
      return t("fiNone");
    case "dsarNone":
      return t("dsarNone");
    case "fiAbove":
    case "fiBelow":
    case "fiNear":
      return t(p.key, { now: n(p.now), base: n(p.base), diff: n(p.diff) });
    case "dsarNear":
      return t("dsarNear", { now: n(p.now), base: n(p.base) });
    case "dsarRatio":
      return t("dsarRatio", { now: n(p.now), base: n(p.base), ratio: formatNumber(p.ratio, { maximumFractionDigits: 1, minimumFractionDigits: 1 }) });
  }
}

export const PRESETS = [
  { id: "6h", seconds: 6 * 3600 },
  { id: "24h", seconds: 86400 },
  { id: "7d", seconds: 7 * 86400 },
  { id: "30d", seconds: 30 * 86400 },
] as const;
export type PresetId = (typeof PRESETS)[number]["id"];
export const DEFAULT_PRESET: PresetId = "24h";
/** The archive serves at most 31 days per request. */
export const MAX_RANGE_S = 31 * 86400;

export type RangeSel = { kind: "preset"; preset: PresetId } | { kind: "custom"; start: number; end: number };

/**
 * The range from the URL: start and end (ISO) make a custom range, its end kept and its length cut to the
 * archive's limit; else range (or the older window) a preset.
 */
export function parseRange(p: URLSearchParams): RangeSel {
  const start = Date.parse(p.get("start") ?? "") / 1000;
  const end = Date.parse(p.get("end") ?? "") / 1000;
  if (Number.isFinite(start) && Number.isFinite(end) && start < end) return { kind: "custom", start: Math.max(start, end - MAX_RANGE_S), end };
  const id = p.get("range") ?? p.get("window");
  return { kind: "preset", preset: PRESETS.find((x) => x.id === id)?.id ?? DEFAULT_PRESET };
}

export function rangeParams(r: RangeSel, base: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  for (const k of ["range", "window", "start", "end"]) p.delete(k);
  if (r.kind === "custom") {
    p.set("start", new Date(r.start * 1000).toISOString());
    p.set("end", new Date(r.end * 1000).toISOString());
  } else if (r.preset !== DEFAULT_PRESET) p.set("range", r.preset);
  return p;
}

/** Seconds since the epoch. */
export function resolveRange(r: RangeSel, nowSec: number): { start: number; end: number } {
  if (r.kind === "custom") return { start: r.start, end: r.end };
  return { start: nowSec - PRESETS.find((x) => x.id === r.preset)!.seconds, end: nowSec };
}

export function rangeProblem(start: number, end: number): "reversed" | "tooLong" | null {
  if (!(start < end)) return "reversed";
  return end - start > MAX_RANGE_S ? "tooLong" : null;
}

export function timeTicks(start: number, end: number, target = 6): { step: number; ticks: number[] } {
  const steps = [60, 300, 600, 1800, 3600, 2 * 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400];
  const span = Math.max(1, end - start);
  const step = steps.find((s) => span / s <= target) ?? 14 * 86400;
  const ticks: number[] = [];
  for (let x = Math.ceil(start / step) * step; x <= end; x += step) ticks.push(x);
  return { step, ticks };
}

/** Frequencies in Hz with two significant digits (0.25, 1.3, 25). */
export function hzText(f: number): string {
  return f >= 10 ? f.toFixed(0) : f >= 1 ? f.toFixed(1) : f.toFixed(2);
}
