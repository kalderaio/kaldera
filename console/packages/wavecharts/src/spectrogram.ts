/**
 * Spectrograms for the seismogram's tracks: a radix-2 real FFT with a Hann window over overlapping
 * frames, power in dB, mapped to a perceptual colour scale. The worker turns the pixels into an ImageBitmap.
 */

/** In-place iterative radix-2 FFT of re/im (length a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n & (n - 1)) throw new RangeError("FFT length must be a power of two");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]!;
      re[i] = re[j]!;
      re[j] = t;
      t = im[i]!;
      im[i] = im[j]!;
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export type Spectrogram = {
  /** Power in dB, frames × bins, frame-major. */
  db: Float32Array;
  frames: number;
  bins: number;
  /** Centre time of frame 0 and the step between frames, ms. */
  t0: number;
  dtMs: number;
  /** Frequency of the last bin (Nyquist), Hz. */
  fmax: number;
};

/**
 * Computes the spectrogram of samples starting at startMs. nfft is chosen from the rate (about 2.5 s of data),
 * and frames overlap so there are about `targetFrames` of them across the window (between 50% and 90% overlap).
 */
export function spectrogram(x: ArrayLike<number>, startMs: number, rate: number, targetFrames = 400): Spectrogram | null {
  const n = x.length;
  let nfft = 1;
  while (nfft < rate * 2.5) nfft <<= 1;
  nfft = Math.max(64, Math.min(1024, nfft));
  if (n < nfft) return null;
  const maxHop = nfft >> 1;
  const minHop = Math.max(1, Math.floor(nfft / 10));
  const hop = Math.max(minHop, Math.min(maxHop, Math.floor((n - nfft) / Math.max(1, targetFrames - 1)) || minHop));
  const frames = Math.floor((n - nfft) / hop) + 1;
  const bins = nfft / 2 + 1;
  const win = new Float64Array(nfft);
  let wsum = 0;
  for (let i = 0; i < nfft; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nfft);
    wsum += win[i]! * win[i]!;
  }
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const db = new Float32Array(frames * bins);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    let mean = 0;
    for (let i = 0; i < nfft; i++) mean += x[o + i]!;
    mean /= nfft;
    for (let i = 0; i < nfft; i++) {
      re[i] = (x[o + i]! - mean) * win[i]!;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < bins; k++) {
      const p = (re[k]! * re[k]! + im[k]! * im[k]!) / (wsum * rate);
      db[f * bins + k] = 10 * Math.log10(p + 1e-20);
    }
  }
  const dtMs = (hop / rate) * 1000;
  return { db, frames, bins, t0: startMs + (nfft / 2 / rate) * 1000, dtMs, fmax: rate / 2 };
}

// A perceptual sequential scale (dark indigo → teal → yellow), 9 stops interpolated to 256 entries. It reads in both
// themes and stays ordered in lightness, so it remains legible for colour-blind users.
const STOPS: [number, number, number][] = [
  [13, 8, 47], [45, 22, 112], [59, 82, 160], [38, 130, 166], [31, 168, 150],
  [84, 197, 104], [168, 219, 52], [232, 226, 40], [253, 245, 170],
];
export const COLORMAP: Uint8ClampedArray = (() => {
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

/**
 * Renders the frequency range [0, fmaxShown] of a spectrogram into RGBA pixels (low frequencies at the bottom),
 * with dB limits from the 5th and 99.5th percentiles of the shown values.
 */
export function spectrogramPixels(s: Spectrogram, fmaxShown = s.fmax): { data: Uint8ClampedArray; width: number; height: number; lo: number; hi: number } {
  const binsShown = Math.max(2, Math.min(s.bins, Math.round((fmaxShown / s.fmax) * (s.bins - 1)) + 1));
  const width = s.frames;
  const height = binsShown;
  const vals = new Float32Array(width * height);
  for (let f = 0; f < width; f++) for (let k = 0; k < height; k++) vals[f * height + k] = s.db[f * s.bins + k]!;
  const sorted = Float32Array.from(vals).sort();
  const lo = sorted[Math.floor(sorted.length * 0.05)]!;
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.995))]!;
  const span = hi - lo || 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let f = 0; f < width; f++) {
    for (let k = 0; k < height; k++) {
      const v = Math.max(0, Math.min(255, Math.round(((vals[f * height + k]! - lo) / span) * 255)));
      const o = ((height - 1 - k) * width + f) * 4;
      data[o] = COLORMAP[v * 3]!;
      data[o + 1] = COLORMAP[v * 3 + 1]!;
      data[o + 2] = COLORMAP[v * 3 + 2]!;
      data[o + 3] = 255;
    }
  }
  return { data, width, height, lo, hi };
}
