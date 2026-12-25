/**
 * Trajectory model of one position component: offset, linear rate, optional annual and semi-annual terms and a step
 * at each equipment change or earthquake marked as one. Rates are mm per year; times are epoch milliseconds.
 */
import { lsq } from "./lsq";

export const MS_PER_YEAR = 365.25 * 86_400_000;
export const MS_PER_DAY = 86_400_000;
/**
 * Daily GNSS noise is not white: a rate's formal sigma from white noise alone is too small by a factor of about
 * two to five. The sigma is scaled by the fit's reduced chi-square and by this factor.
 */
export const COLOURED_NOISE_FACTOR = 3;
export const MIN_FIT_DAYS = 30;

export type FitOptions = { seasonal: boolean; steps: number[] };
export type Step = { at: number; size: number; sigma: number };
export type ComponentFit = {
  rate: number;
  rateSigma: number;
  offset: number;
  annualAmplitude: number;
  steps: Step[];
  wrms: number;
  chi2r: number;
  n: number;
  /** The model at t, or only some of its parts. */
  at: (t: number, parts?: Partial<Record<"offset" | "trend" | "seasonal" | "steps", boolean>>) => number;
};

export function fitComponent(t: number[], y: number[], s: number[], opts: FitOptions, keep?: boolean[]): ComponentFit | null {
  const idx = t.map((_, i) => i).filter((i) => (keep ? keep[i] : true) && Number.isFinite(y[i]) && s[i]! > 0);
  if (idx.length < 3) return null;
  const t0 = t[idx[0]!]!;
  const t1 = t[idx[idx.length - 1]!]!;
  if (t1 - t0 < MIN_FIT_DAYS * MS_PER_DAY * 0.5) return null;
  const tm = (t0 + t1) / 2;
  // A step is estimated only when data lie on both sides of it.
  const steps = opts.steps.filter((at) => idx.some((i) => t[i]! < at) && idx.some((i) => t[i]! >= at)).sort((a, b) => a - b);
  // Seasonal terms need about a year of data; shorter windows cannot separate them from the trend.
  const seasonal = opts.seasonal && t1 - t0 >= 0.9 * MS_PER_YEAR;
  const row = (ti: number) => {
    const yr = (ti - tm) / MS_PER_YEAR;
    const w = 2 * Math.PI * (ti / MS_PER_YEAR);
    const r = [1, yr];
    if (seasonal) r.push(Math.sin(w), Math.cos(w), Math.sin(2 * w), Math.cos(2 * w));
    for (const at of steps) r.push(ti >= at ? 1 : 0);
    return r;
  };
  const res = lsq(idx.map((i) => row(t[i]!)), idx.map((i) => y[i]!), idx.map((i) => s[i]!));
  if (!res) return null;
  const chi2r = res.dof > 0 ? res.chi2 / res.dof : 1;
  const scale = Math.sqrt(Math.max(1, chi2r));
  const sd = (k: number) => Math.sqrt(res.cov[k]![k]!) * scale;
  const so = seasonal ? 6 : 2;
  const wsum = idx.reduce((a, i) => a + 1 / s[i]! ** 2, 0);
  const wrms = Math.sqrt(idx.reduce((a, i, k) => a + res.residuals[k]! ** 2 / s[i]! ** 2, 0) / wsum);
  const x = res.x;
  return {
    rate: x[1]!,
    rateSigma: sd(1) * COLOURED_NOISE_FACTOR,
    offset: x[0]!,
    annualAmplitude: seasonal ? Math.hypot(x[2]!, x[3]!) : 0,
    steps: steps.map((at, k) => ({ at, size: x[so + k]!, sigma: sd(so + k) })),
    wrms,
    chi2r,
    n: idx.length,
    at: (ti, parts = { offset: true, trend: true, seasonal: true, steps: true }) => {
      const r = row(ti);
      let v = 0;
      if (parts.offset) v += x[0]!;
      if (parts.trend) v += x[1]! * r[1]!;
      if (parts.seasonal && seasonal) for (let k = 2; k < 6; k++) v += x[k]! * r[k]!;
      if (parts.steps) for (let k = 0; k < steps.length; k++) v += x[so + k]! * r[so + k]!;
      return v;
    },
  };
}

export type Removal = { trend: boolean; seasonal: boolean; steps: boolean };
export const NO_REMOVAL: Removal = { trend: false, seasonal: false, steps: false };

/** The series with the chosen parts of its fitted model taken out, keeping its level at the first epoch. */
export function removeModel(t: number[], y: number[], fit: ComponentFit | null, remove: Removal): number[] {
  if (!fit || (!remove.trend && !remove.seasonal && !remove.steps)) return y;
  const parts = { offset: false, trend: remove.trend, seasonal: remove.seasonal, steps: remove.steps };
  const base = t.length ? fit.at(t[0]!, parts) : 0;
  return y.map((v, i) => v - (fit.at(t[i]!, parts) - base));
}

/** Robust outliers: more than k scaled median absolute deviations from a running median of the residuals. */
export function robustOutliers(y: number[], k = 5, half = 7): boolean[] {
  const out = new Array<boolean>(y.length).fill(false);
  const med = (a: number[]) => {
    const s = [...a].sort((p, q) => p - q);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  const resid = y.map((_, i) => {
    const w = y.slice(Math.max(0, i - half), Math.min(y.length, i + half + 1)).filter(Number.isFinite);
    return w.length ? y[i]! - med(w) : 0;
  });
  const mad = 1.4826 * med(resid.map(Math.abs).filter(Number.isFinite)) || 1;
  resid.forEach((r, i) => (out[i] = Math.abs(r) > k * mad));
  return out;
}
