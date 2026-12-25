/**
 * Radix-2 FFTs with cached twiddle and bit-reversal tables, and real transforms packed into a half-length complex
 * one, fast enough for an hour of 100 Hz samples in a worker.
 */

type Plan = { n: number; cos: Float64Array; sin: Float64Array; rev: Uint32Array };
const plans = new Map<number, Plan>();

function plan(n: number): Plan {
  let p = plans.get(n);
  if (p) return p;
  if (n < 1 || n & (n - 1)) throw new RangeError("FFT length must be a power of two");
  const half = n >> 1;
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let i = 0; i < half; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0, v = i; b < bits; b++, v >>= 1) r = (r << 1) | (v & 1);
    rev[i] = r;
  }
  p = { n, cos, sin, rev };
  if (plans.size > 16) plans.delete(plans.keys().next().value!);
  plans.set(n, p);
  return p;
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** In-place forward complex FFT (e^-i), or the unscaled inverse with inverse = true. */
export function cfft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n <= 1) return;
  const { cos, sin, rev } = plan(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i]!;
    if (i < j) {
      let t = re[i]!;
      re[i] = re[j]!;
      re[j] = t;
      t = im[i]!;
      im[i] = im[j]!;
      im[j] = t;
    }
  }
  const sgn = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const wr = cos[t]!;
        const wi = sgn * sin[t]!;
        const a = start + k;
        const b = a + half;
        const xr = re[b]! * wr - im[b]! * wi;
        const xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
      }
    }
  }
}

/** The one-sided spectrum (n/2 + 1 bins) of x zero-padded or cut to n, a power of two of at least 2. */
export function rfft(x: ArrayLike<number>, n: number): { re: Float64Array; im: Float64Array } {
  const m = n >> 1;
  const zr = new Float64Array(m);
  const zi = new Float64Array(m);
  const len = Math.min(x.length, n);
  for (let i = 0; i < len; i++) {
    if (i & 1) zi[i >> 1] = x[i]!;
    else zr[i >> 1] = x[i]!;
  }
  cfft(zr, zi);
  const re = new Float64Array(m + 1);
  const im = new Float64Array(m + 1);
  const { cos, sin } = plan(n);
  for (let k = 0; k <= m; k++) {
    const a = k % m;
    const b = (m - k) % m;
    const er = (zr[a]! + zr[b]!) / 2;
    const ei = (zi[a]! - zi[b]!) / 2;
    const or = (zi[a]! + zi[b]!) / 2;
    const oi = -(zr[a]! - zr[b]!) / 2;
    const wr = k < m ? cos[k]! : -1;
    const wi = k < m ? sin[k]! : 0;
    re[k] = er + or * wr - oi * wi;
    im[k] = ei + or * wi + oi * wr;
  }
  return { re, im };
}

/** The inverse of rfft: n real samples from n/2 + 1 bins (the imaginary parts of DC and Nyquist are ignored). */
export function irfft(re: Float64Array, im: Float64Array, n: number): Float64Array {
  const m = n >> 1;
  const zr = new Float64Array(m);
  const zi = new Float64Array(m);
  const { cos, sin } = plan(n);
  for (let k = 0; k < m; k++) {
    const xr = re[k]!;
    const xi = k === 0 ? 0 : im[k]!;
    const yr = re[m - k]!;
    const yi = m - k === m || m - k === 0 ? 0 : -im[m - k]!;
    const er = (xr + yr) / 2;
    const ei = (xi + yi) / 2;
    // (X - conj(X[m-k])) / (2 W^k), with 1 / W^k = conj(W^k).
    const dr = (xr - yr) / 2;
    const di = (xi - yi) / 2;
    const wr = cos[k]!;
    const wi = -sin[k]!;
    const or = dr * wr - di * wi;
    const oi = dr * wi + di * wr;
    zr[k] = er - oi;
    zi[k] = ei + or;
  }
  cfft(zr, zi, true);
  const out = new Float64Array(n);
  for (let k = 0; k < m; k++) {
    out[2 * k] = zr[k]! / m;
    out[2 * k + 1] = zi[k]! / m;
  }
  return out;
}
