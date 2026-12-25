/**
 * Spectra of a window: the amplitude spectrum, Welch's power spectral density (as scipy.signal.welch with a Hann
 * window, constant detrend, density scaling, one-sided), the peak and centroid frequencies and the frequency index.
 */
import { nextPow2, rfft } from "./fft";

export type Spectrum = { f: Float64Array; amp: Float64Array };

export type Psd = { f: Float64Array; psd: Float64Array; segments: number; nperseg: number };

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

function demeaned(x: ArrayLike<number>, a = 0, b = x.length): Float64Array {
  const n = b - a;
  let m = 0;
  for (let i = a; i < b; i++) m += x[i]!;
  m /= n || 1;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = x[a + i]! - m;
  return y;
}

/**
 * The one-sided amplitude spectrum of a Hann-tapered window: a sinusoid of amplitude A reads A at its frequency
 * (the window's coherent gain is divided out). Units are the signal's.
 */
export function amplitudeSpectrum(x: ArrayLike<number>, rate: number): Spectrum {
  const n = x.length;
  const y = demeaned(x);
  const w = hann(n);
  let wsum = 0;
  for (let i = 0; i < n; i++) {
    y[i] = y[i]! * w[i]!;
    wsum += w[i]!;
  }
  const nfft = nextPow2(Math.max(2, n));
  const s = rfft(y, nfft);
  const bins = nfft / 2 + 1;
  const f = new Float64Array(bins);
  const amp = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    f[k] = (k * rate) / nfft;
    const m = Math.hypot(s.re[k]!, s.im[k]!) / (wsum || 1);
    amp[k] = k === 0 || k === bins - 1 ? m : 2 * m;
  }
  return { f, amp };
}

/**
 * Welch's PSD: segments of nperseg samples (a power of two; by default the largest of at most a quarter of the
 * window, 16 to 4096) overlapping by half. White noise of variance σ² reads 2σ²/rate.
 */
export function welch(x: ArrayLike<number>, rate: number, nperseg?: number): Psd {
  const n = x.length;
  const below = (v: number) => (nextPow2(v) > v ? nextPow2(v) / 2 : v);
  const seg = Math.max(2, Math.min(nperseg ?? Math.min(4096, Math.max(16, below(Math.floor(n / 4)))), below(n)));
  const step = seg >> 1;
  const w = hann(seg);
  let scale = 0;
  for (let i = 0; i < seg; i++) scale += w[i]! * w[i]!;
  scale = 1 / (rate * scale);
  const bins = seg / 2 + 1;
  const acc = new Float64Array(bins);
  let count = 0;
  for (let o = 0; o + seg <= n; o += step) {
    const y = demeaned(x, o, o + seg);
    for (let i = 0; i < seg; i++) y[i] = y[i]! * w[i]!;
    const s = rfft(y, seg);
    for (let k = 0; k < bins; k++) acc[k] = acc[k]! + s.re[k]! * s.re[k]! + s.im[k]! * s.im[k]!;
    count++;
  }
  const f = new Float64Array(bins);
  const psd = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    f[k] = (k * rate) / seg;
    const p = (acc[k]! / Math.max(1, count)) * scale;
    psd[k] = k === 0 || (k === bins - 1 && seg % 2 === 0) ? p : 2 * p;
  }
  return { f, psd, segments: count, nperseg: seg };
}

/** The frequency of the largest value within [fmin, fmax], or null. */
export function peakFrequency(f: ArrayLike<number>, v: ArrayLike<number>, fmin = 0, fmax = Infinity): { f: number; value: number } | null {
  let best = -1;
  for (let k = 0; k < f.length; k++) {
    if (f[k]! <= fmin || f[k]! > fmax) continue;
    if (best < 0 || v[k]! > v[best]!) best = k;
  }
  return best < 0 ? null : { f: f[best]!, value: v[best]! };
}

/** The power-weighted mean frequency within [fmin, fmax] (the spectral centroid), or null. */
export function centroidFrequency(f: ArrayLike<number>, amp: ArrayLike<number>, fmin = 0, fmax = Infinity): number | null {
  let num = 0;
  let den = 0;
  for (let k = 0; k < f.length; k++) {
    if (f[k]! <= fmin || f[k]! > fmax) continue;
    const p = amp[k]! * amp[k]!;
    num += f[k]! * p;
    den += p;
  }
  return den > 0 ? num / den : null;
}

export type FiBands = { lower: [number, number]; upper: [number, number] };

function meanIn(f: ArrayLike<number>, amp: ArrayLike<number>, b: [number, number]): number | null {
  let s = 0;
  let n = 0;
  for (let k = 0; k < f.length; k++) {
    if (f[k]! >= b[0] && f[k]! < b[1]) {
      s += amp[k]!;
      n++;
    }
  }
  return n ? s / n : null;
}

/**
 * The frequency index, log10(mean amplitude in the upper band / mean amplitude in the lower band). Null when a band
 * reaches past the spectrum or holds no bins.
 */
export function frequencyIndex(s: Spectrum, bands: FiBands): number | null {
  const top = s.f[s.f.length - 1] ?? 0;
  if (bands.lower[1] > top || bands.upper[1] > top) return null;
  const lo = meanIn(s.f, s.amp, bands.lower);
  const hi = meanIn(s.f, s.amp, bands.upper);
  return lo && hi && lo > 0 && hi > 0 ? Math.log10(hi / lo) : null;
}
