const DAY = 86_400_000;

/** One camera's recordings: what is stored now, what arrives per day, and after how many days it leaves (0 = never). */
export type Flow = { bytes: number; perDay: number; deleteAfterDays: number };

/**
 * Bytes a flow holds `d` days from now. With a retention, only the last `deleteAfterDays + delayDays` of recordings
 * stay, so it levels off there; anything already older is gone once the deletion delay has passed.
 */
export function flowAt(f: Flow, d: number, delayDays: number): number {
  const grown = f.bytes + f.perDay * d;
  if (f.deleteAfterDays <= 0) return grown;
  const plateau = f.perDay * (f.deleteAfterDays + delayDays);
  if (f.bytes <= plateau) return Math.min(grown, plateau);
  return d < delayDays ? grown : plateau;
}

/** Long-run bytes of the flows, or null when one of them grows for ever. */
export function plateauOf(flows: Flow[], delayDays: number): number | null {
  if (flows.some((f) => f.deleteAfterDays <= 0 && f.perDay > 0)) return null;
  return flows.reduce((n, f) => n + (f.deleteAfterDays <= 0 ? f.bytes : f.perDay * (f.deleteAfterDays + delayDays)), 0);
}

export type Projection = {
  points: { t: number; used: number; camera: number }[];
  /** When the store fills, or null when not within the horizon (or capacity is unknown). */
  fullAt: number | null;
  full: boolean;
  horizonDays: number;
  cameraPlateau: number | null;
};

/**
 * Store usage ahead of `now`: cameras by their flows, everything else growing at `otherPerDay`. The chart's
 * horizon reaches a little past the day it fills, or `years` when it does not.
 */
export function projectStorage(p: {
  now: number;
  capacity: number;
  used: number;
  otherPerDay: number;
  flows: Flow[];
  deleteDelayDays: number;
  years?: number;
  samples?: number;
}): Projection {
  const years = p.years ?? 5;
  const samples = p.samples ?? 60;
  const maxDays = years * 365;
  const base = p.used - p.flows.reduce((n, f) => n + f.bytes, 0);
  const camera = (d: number) => p.flows.reduce((n, f) => n + flowAt(f, d, p.deleteDelayDays), 0);
  const used = (d: number) => base + camera(d) + Math.max(0, p.otherPerDay) * d;
  let fullDay: number | null = null;
  if (p.capacity > 0) {
    if (used(0) >= p.capacity) fullDay = 0;
    else
      for (let d = 1; d <= maxDays; d++) {
        const u = used(d);
        if (u >= p.capacity) {
          const prev = used(d - 1);
          fullDay = d - 1 + (p.capacity - prev) / (u - prev);
          break;
        }
      }
  }
  const horizonDays = fullDay === null ? maxDays : Math.min(maxDays, Math.max(30, Math.ceil(fullDay * 1.3)));
  const points = Array.from({ length: samples + 1 }, (_, i) => {
    const d = (horizonDays * i) / samples;
    return { t: p.now + d * DAY, used: used(d), camera: camera(d) };
  });
  return { points, fullAt: fullDay === null ? null : p.now + fullDay * DAY, full: fullDay === 0, horizonDays, cameraPlateau: plateauOf(p.flows, p.deleteDelayDays) };
}

/** Below this share of the capacity at its peak, the data would be a sliver under the capacity line. */
export const CAPACITY_IN_SCALE = 0.4;

/**
 * The chart's top. When the projected use comes within CAPACITY_IN_SCALE of the capacity (or reaches it), the capacity
 * is drawn to scale; otherwise the axis fits the data and the capacity is a marker above the chart, with the peak's
 * share of it.
 */
export function chartScale(peak: number, capacity: number): { top: number; capacityInScale: boolean; peakShare: number | null } {
  const inScale = capacity > 0 && peak >= capacity * CAPACITY_IN_SCALE;
  const top = (inScale ? Math.max(capacity, peak) : niceCeil(peak * 1.1)) * (inScale ? 1.08 : 1) || 1;
  return { top, capacityInScale: inScale, peakShare: capacity > 0 ? peak / capacity : null };
}

/** The next 1, 2 or 5 × 10^n at or above v. */
export function niceCeil(v: number): number {
  if (v <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/**
 * Average bytes per day over the whole days of daily buckets before today (UTC), counting only days since the
 * stream's first file.
 */
export function dailyRate(buckets: { start: string; bytes: number }[], now: number, first: string | null, days: number): number {
  const today = Math.floor(now / DAY) * DAY;
  const since = Math.max(today - days * DAY, first ? Math.floor(Date.parse(first) / DAY) * DAY : -Infinity);
  const n = Math.round((today - since) / DAY);
  if (n <= 0) return 0;
  const sum = buckets.filter((b) => Date.parse(b.start) >= since && Date.parse(b.start) < today).reduce((s, b) => s + b.bytes, 0);
  return sum / n;
}
