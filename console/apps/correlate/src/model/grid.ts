import type { Range, Step, Transform } from "./spec";

const DAY = 86_400;

/** Consecutive bins in the volcano's zone; times are seconds since the epoch, `edges` one longer than the bins. */
export type Grid = { step: Step; zone: string; n: number; edges: Float64Array };

/** Measurements as they came: a time and a value each, in time order. */
export type Raw = { t: number[]; v: number[] };
export type Aggregate = "sum" | "mean" | "median" | "max";

const clocks = new Map<string, Intl.DateTimeFormat>();
function clock(zone: string): Intl.DateTimeFormat {
  let f = clocks.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    clocks.set(zone, f);
  }
  return f;
}

/** Seconds the zone is ahead of UTC at a moment. */
export function offsetAt(t: number, zone: string): number {
  const p: Record<string, number> = {};
  const whole = Math.floor(t);
  for (const x of clock(zone).formatToParts(whole * 1000)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) / 1000 - whole;
}

/** Local midnight at or before a moment. */
export function dayStart(t: number, zone: string): number {
  const off = offsetAt(t, zone);
  const guess = Math.floor((t + off) / DAY) * DAY - off;
  // The clocks may have changed since midnight.
  return guess + off - offsetAt(guess, zone);
}

function start(t: number, step: Step, zone: string): number {
  if (step === "hour") return Math.floor(t / 3600) * 3600;
  const day = dayStart(t, zone);
  if (step === "day") return day;
  const monday = (new Date((day + offsetAt(day, zone)) * 1000).getUTCDay() + 6) % 7;
  return dayStart(day - monday * DAY + DAY / 2, zone);
}

const next = (t: number, step: Step, zone: string): number =>
  step === "hour" ? t + 3600 : dayStart(t + (step === "day" ? 1.5 : 7.5) * DAY, zone);

/** The bins that overlap [from, to). */
export function makeGrid(from: number, to: number, step: Step, zone: string): Grid {
  const edges = [start(from, step, zone)];
  while (edges[edges.length - 1]! < to && edges.length < 12_000) edges.push(next(edges[edges.length - 1]!, step, zone));
  return { step, zone, n: edges.length - 1, edges: Float64Array.from(edges) };
}

/** As many bins as `like`, from another start: a period to lay over this one. */
export function gridFrom(from: number, like: Grid): Grid {
  const edges = [start(from, like.step, like.zone)];
  while (edges.length <= like.n) edges.push(next(edges[edges.length - 1]!, like.step, like.zone));
  return { ...like, edges: Float64Array.from(edges) };
}

/** The bin a moment falls in; -1 before the first and n after the last. */
export function binAt(g: Grid, t: number): number {
  if (t < g.edges[0]!) return -1;
  if (t >= g.edges[g.n]!) return g.n;
  let lo = 0;
  let hi = g.n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.edges[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function windowOf(range: Range, now: number): { from: number; to: number } {
  if (range.kind === "fixed" && range.from && range.to) return { from: Date.parse(range.from) / 1000, to: Math.min(now, Date.parse(range.to) / 1000) };
  return { from: now - (range.days ?? 90) * DAY, to: now };
}

/** Hours up to two weeks, then days. Hours are refused beyond 31 days: no screen shows that many. */
export function stepFor(asked: "auto" | Step, from: number, to: number): Step {
  const days = (to - from) / DAY;
  if (asked === "auto") return days <= 14 ? "hour" : "day";
  return asked === "hour" && days > 32 ? "day" : asked;
}

function aggregate(xs: number[], how: Aggregate): number {
  if (how === "median") {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  }
  if (how === "max") return xs.reduce((a, b) => Math.max(a, b), -Infinity);
  const sum = xs.reduce((a, b) => a + b, 0);
  return how === "sum" ? sum : sum / xs.length;
}

/** One value per bin, NaN where nothing was measured: a gap is never filled in. */
export function toBins(raw: Raw, g: Grid, how: Aggregate): Float64Array {
  const out = new Float64Array(g.n).fill(NaN);
  let bin = -1;
  let xs: number[] = [];
  const flush = () => {
    if (bin >= 0 && bin < g.n && xs.length) out[bin] = aggregate(xs, how);
    xs = [];
  };
  for (let i = 0; i < raw.t.length; i++) {
    const v = raw.v[i]!;
    if (!Number.isFinite(v)) continue;
    const k = binAt(g, raw.t[i]!);
    if (k !== bin) {
      flush();
      bin = k;
    }
    xs.push(v);
  }
  flush();
  return out;
}

export const SMOOTH_BINS = 7;

export function transform(x: Float64Array, how: Transform): Float64Array {
  if (how === "none") return x;
  const out = new Float64Array(x.length).fill(NaN);
  if (how === "cumulative") {
    let sum = 0;
    x.forEach((v, i) => {
      if (!Number.isNaN(v)) out[i] = sum += v;
    });
  } else if (how === "change") {
    const first = x.find((v) => !Number.isNaN(v));
    if (first !== undefined) x.forEach((v, i) => (out[i] = v - first));
  } else {
    // The mean of the bins up to this one, so nothing shows before it happened; at least half must be measured.
    for (let i = 0; i < x.length; i++) {
      const xs = Array.from(x.subarray(Math.max(0, i - SMOOTH_BINS + 1), i + 1)).filter((v) => !Number.isNaN(v));
      if (!Number.isNaN(x[i]!) && xs.length * 2 >= SMOOTH_BINS) out[i] = xs.reduce((a, b) => a + b, 0) / xs.length;
    }
  }
  return out;
}

/** The series drawn `by` bins later. */
export function shifted(x: Float64Array, by: number): Float64Array {
  if (by === 0) return x;
  const out = new Float64Array(x.length).fill(NaN);
  for (let i = 0; i < x.length; i++) if (i - by >= 0 && i - by < x.length) out[i] = x[i - by]!;
  return out;
}

export function extent(xs: Float64Array[], positive = false): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of xs)
    for (const v of x) {
      if (Number.isNaN(v) || (positive && v <= 0)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  return lo <= hi ? [lo, hi] : null;
}
