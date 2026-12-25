/**
 * Amplitude measurements for magnitudes: the zero-to-peak or largest peak-to-peak swing of a trace in a window, and
 * the coda end as the magnitude application finds it (the 1 s RMS envelope of the band-passed trace, after its
 * peak, falling below k times the noise before the event and staying there).
 */
import { butterSos, sosfiltfilt } from "../filter";

export type AmplitudeMode = "zero-to-peak" | "peak-to-peak";

export type PeakAmplitude = {
  value: number;
  /** The peak (zero-to-peak), or the first and second extremes of the swing (peak-to-peak), ms. */
  at: number;
  at2: number | null;
  /** Twice the swing's duration (peak-to-peak), else null. */
  periodS: number | null;
};

/** The amplitude of y (start ms, rate Hz) in [t0, t1]; null without two samples there. */
export function peakAmplitude(y: ArrayLike<number>, start: number, rate: number, t0: number, t1: number, mode: AmplitudeMode): PeakAmplitude | null {
  const a = Math.max(0, Math.ceil(((t0 - start) * rate) / 1000));
  const b = Math.min(y.length - 1, Math.floor(((t1 - start) * rate) / 1000));
  if (b - a < 1) return null;
  const tOf = (i: number) => start + (i * 1000) / rate;
  if (mode === "zero-to-peak") {
    let best = a;
    for (let i = a; i <= b; i++) if (Math.abs(y[i]!) > Math.abs(y[best]!)) best = i;
    return { value: Math.abs(y[best]!), at: tOf(best), at2: null, periodS: null };
  }
  // Successive extremes: the window's ends, and every turning point between.
  const ext: number[] = [a];
  for (let i = a + 1; i < b; i++) {
    const d1 = y[i]! - y[i - 1]!;
    const d2 = y[i + 1]! - y[i]!;
    if ((d1 > 0 && d2 <= 0) || (d1 < 0 && d2 >= 0)) ext.push(i);
  }
  ext.push(b);
  let best = 0;
  for (let k = 1; k + 1 < ext.length; k++) if (Math.abs(y[ext[k + 1]!]! - y[ext[k]!]!) > Math.abs(y[ext[best + 1]!]! - y[ext[best]!]!)) best = k;
  const i1 = ext[best]!;
  const i2 = ext[best + 1]!;
  return { value: Math.abs(y[i2]! - y[i1]!), at: tOf(i1), at2: tOf(i2), periodS: (2 * (i2 - i1)) / rate };
}

export type CodaSettings = {
  k: number;
  smooth_s: number;
  quiet_s: number;
  noise_s: number;
  max_s: number;
  band: [number, number];
};

export const CODA_DEFAULTS: CodaSettings = { k: 2, smooth_s: 1, quiet_s: 5, noise_s: 20, max_s: 300, band: [1, 20] };

function rmsEnvelope(x: Float64Array, n: number): Float64Array {
  const out = new Float64Array(x.length);
  const half = Math.floor(n / 2);
  let s = 0;
  const sq = (i: number) => (i >= 0 && i < x.length ? x[i]! * x[i]! : 0);
  for (let i = -half; i < n - half; i++) s += sq(i);
  for (let i = 0; i < x.length; i++) {
    out[i] = Math.sqrt(Math.max(0, s) / n);
    s += sq(i + n - half) - sq(i - half);
  }
  return out;
}

/**
 * The coda end, ms, of counts x (start ms, rate Hz) for an onset; noise before `eventStart` (default the onset), the
 * peak before `eventEnd`. Null when the noise or the signal is missing, the peak does not clear k times the noise,
 * or the coda lasts beyond max_s.
 */
export function codaEnd(x: ArrayLike<number>, start: number, rate: number, onset: number, s: CodaSettings, eventStart?: number, eventEnd?: number): { end: number; durationS: number; noise: number } | null {
  const n = x.length;
  if (n < 8) return null;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i]!;
  mean /= n;
  const y = new Float64Array(n);
  const ramp = Math.floor(n * 0.02);
  for (let i = 0; i < n; i++) {
    const w = i < ramp ? 0.5 * (1 - Math.cos((Math.PI * i) / ramp)) : i >= n - ramp ? 0.5 * (1 - Math.cos((Math.PI * (n - 1 - i)) / ramp)) : 1;
    y[i] = (x[i]! - mean) * w;
  }
  let f: Float64Array;
  try {
    f = sosfiltfilt(butterSos({ type: "bp", lo: s.band[0], hi: Math.min(s.band[1], 0.45 * rate) }, rate), y);
  } catch {
    return null;
  }
  const env = rmsEnvelope(f, Math.max(1, Math.round(s.smooth_s * rate)));
  const idx = (t: number) => Math.round(((t - start) * rate) / 1000);
  const i0 = idx(onset);
  const n0 = eventStart === undefined ? i0 : Math.min(i0, idx(eventStart));
  const pre = Math.round(s.noise_s * rate);
  const half = Math.round((s.smooth_s * rate) / 2);
  if (n0 - pre < 0 || i0 >= env.length) return null;
  const stopNoise = n0 - Math.max(half, Math.round(2 * rate));
  let ns = 0;
  let nc = 0;
  for (let i = n0 - pre; i < stopNoise; i++) {
    ns += f[i]! * f[i]!;
    nc++;
  }
  const noise = nc > 0 ? Math.sqrt(ns / nc) : 0;
  const last = Math.min(env.length - half, i0 + Math.round(s.max_s * rate));
  if (!(noise > 0) || last <= i0) return null;
  const segLen = last - i0;
  const stop = eventEnd === undefined ? segLen : Math.max(1, Math.min(segLen, Math.round(((eventEnd - onset) * rate) / 1000)));
  let ip = 0;
  for (let i = 1; i < stop; i++) if (env[i0 + i]! > env[i0 + ip]!) ip = i;
  const thr = s.k * noise;
  if (env[i0 + ip]! < thr) return null;
  const q = Math.max(1, Math.round(s.quiet_s * rate));
  let run = 0;
  for (let i = ip; i < segLen; i++) {
    run = env[i0 + i]! < thr ? run + 1 : 0;
    if (run === q) {
      const durationS = (i - q + 1) / rate;
      return { end: onset + durationS * 1000, durationS, noise };
    }
  }
  return null;
}
