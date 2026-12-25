/**
 * Condition forecasts: a least-squares line through a daily series, projected forward with a prediction band, and
 * the time it crosses a limit. Battery voltage is fitted to its nightly minimum (the battery alone, without the
 * panel), the others to their daily maximum, so the forecast follows the worst case.
 */

export type Sample = { t: number; v: number };
export type Fit = { slope: number; intercept: number; r2: number; sigma: number; n: number; tMean: number; sxx: number };

const DAY = 86_400_000;
/** A crossing further ahead than this says nothing: the trend is flat. (Far enough out it is not even a valid date.) */
const MAX_AHEAD = 3650 * DAY;

export function fitLine(points: Sample[]): Fit | null {
  const n = points.length;
  if (n < 3) return null;
  const tMean = points.reduce((s, p) => s + p.t, 0) / n;
  const vMean = points.reduce((s, p) => s + p.v, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    sxx += (p.t - tMean) ** 2;
    sxy += (p.t - tMean) * (p.v - vMean);
    syy += (p.v - vMean) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = vMean - slope * tMean;
  const sse = points.reduce((s, p) => s + (p.v - (intercept + slope * p.t)) ** 2, 0);
  return { slope, intercept, r2: syy === 0 ? 1 : Math.max(0, 1 - sse / syy), sigma: Math.sqrt(sse / Math.max(1, n - 2)), n, tMean, sxx };
}

export const valueAt = (f: Fit, t: number) => f.intercept + f.slope * t;

/** Half-width of the ~95 % prediction band at t: grows with distance from the data. */
export const bandAt = (f: Fit, t: number) => 2 * f.sigma * Math.sqrt(1 + 1 / f.n + (t - f.tMean) ** 2 / f.sxx);

/**
 * When the trend reaches level, moving in direction, after `after`; null when it is moving away or flat, which a
 * crossing more than ten years ahead counts as. A series
 * already past the level crosses at `after`.
 */
export function crossing(f: Fit, level: number, direction: "falling" | "rising", after: number): number | null {
  const now = valueAt(f, after);
  const past = direction === "falling" ? now <= level : now >= level;
  if (past) return after;
  if (direction === "falling" ? f.slope >= 0 : f.slope <= 0) return null;
  const at = (level - f.intercept) / f.slope;
  return at - after > MAX_AHEAD ? null : at;
}

/** One value per day: the minimum or maximum of the samples in it. */
export function daily(samples: Sample[], pick: "min" | "max"): Sample[] {
  const byDay = new Map<number, number>();
  for (const s of samples) {
    const d = Math.floor(s.t / DAY) * DAY + DAY / 2;
    const prev = byDay.get(d);
    byDay.set(d, prev === undefined ? s.v : pick === "min" ? Math.min(prev, s.v) : Math.max(prev, s.v));
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
}

/** 0–1: the fit's r², the length of history (two weeks for full weight), and how far ahead the crossing is. */
export function confidence(f: Fit, crossesAt: number | null, now: number): number {
  const history = Math.min(1, f.n / 14);
  const ahead = crossesAt === null ? 0 : Math.exp(-Math.max(0, crossesAt - now) / (60 * DAY));
  return Math.round(Math.max(0, Math.min(1, f.r2 * history * (0.4 + 0.6 * ahead))) * 100) / 100;
}

export type ForecastResult = {
  fit: Fit;
  projection: { t: number; v: number; lo: number; hi: number }[];
  crossesWarning: number | null;
  crossesFault: number | null;
  confidence: number;
};

export function forecastSeries(series: Sample[], opts: { warning: number; fault: number; direction: "falling" | "rising"; now: number; horizonDays: number }): ForecastResult | null {
  const fit = fitLine(series);
  if (!fit) return null;
  const projection = Array.from({ length: opts.horizonDays + 1 }, (_, i) => {
    const t = opts.now + i * DAY;
    const v = valueAt(fit, t);
    const b = bandAt(fit, t);
    return { t, v, lo: v - b, hi: v + b };
  });
  const crossesWarning = crossing(fit, opts.warning, opts.direction, opts.now);
  const crossesFault = crossing(fit, opts.fault, opts.direction, opts.now);
  return { fit, projection, crossesWarning, crossesFault, confidence: confidence(fit, crossesWarning ?? crossesFault, opts.now) };
}

/** The act-by date of a prediction: the crossing less the days a field visit needs, never before now. */
export const actBy = (crossesAt: number, now: number, leadDays: number) => Math.max(now, crossesAt - leadDays * DAY);
