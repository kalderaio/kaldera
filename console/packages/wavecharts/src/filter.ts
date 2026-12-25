/**
 * Butterworth filters as second-order sections, designed as SciPy's butter(N, Wn, btype, fs=…, output="sos")
 * does (analog prototype, frequency transform, bilinear transform with pre-warping), and applied as sosfilt
 * (transposed direct form II, causal) and sosfiltfilt (forward and backward with odd extension and steady-state
 * initial conditions, zero-phase). The server uses the same design for helicorder envelopes, and both
 * are checked against SciPy.
 *
 * Section pairing differs from SciPy's (each conjugate pole pair takes two zeros), which changes rounding only:
 * the cascade's transfer function is the same, and outputs agree to about 1e-9 relative.
 */

export type FilterSpec =
  | { type: "bp"; lo: number; hi: number }
  | { type: "hp"; f: number }
  | { type: "lp"; f: number };

/** Filter specs in the wire and URL form: "bp:0.5:15", "hp:1", "lp:5". */
export function parseFilter(s: string | null | undefined): FilterSpec | null {
  if (!s) return null;
  const parts = s.split(":");
  const nums = parts.slice(1).map(Number);
  if (nums.some((n) => !(n > 0) || !Number.isFinite(n))) return null;
  if (parts[0] === "bp" && nums.length === 2 && nums[0]! < nums[1]!) return { type: "bp", lo: nums[0]!, hi: nums[1]! };
  if (parts[0] === "hp" && nums.length === 1) return { type: "hp", f: nums[0]! };
  if (parts[0] === "lp" && nums.length === 1) return { type: "lp", f: nums[0]! };
  return null;
}

export function filterKey(f: FilterSpec | null): string {
  if (!f) return "";
  return f.type === "bp" ? `bp:${f.lo}:${f.hi}` : `${f.type}:${f.f}`;
}

/** Second-order sections, six numbers each: b0 b1 b2 a0 a1 a2 (a0 = 1). */
export type Sos = Float64Array;

type C = { re: number; im: number };
const c = (re: number, im = 0): C => ({ re, im });
const add = (a: C, b: C): C => c(a.re + b.re, a.im + b.im);
const sub = (a: C, b: C): C => c(a.re - b.re, a.im - b.im);
const mul = (a: C, b: C): C => c(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const div = (a: C, b: C): C => {
  const d = b.re * b.re + b.im * b.im;
  return c((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d);
};
const scale = (a: C, k: number): C => c(a.re * k, a.im * k);
function csqrt(a: C): C {
  const r = Math.hypot(a.re, a.im);
  const re = Math.sqrt((r + a.re) / 2);
  const im = Math.sign(a.im || 1) * Math.sqrt(Math.max(0, (r - a.re) / 2));
  // Principal root, as NumPy: for a negative real number (im = +0) the root is +i·sqrt(|a|).
  return c(re, a.im === 0 && a.re < 0 ? Math.sqrt(-a.re) : im);
}

/**
 * Designs a Butterworth filter of order n (4 by default) for sampling rate fs. Throws when a corner is not
 * below the Nyquist frequency.
 */
export function butterSos(spec: FilterSpec, fs: number, order = 4): Sos {
  const nyq = fs / 2;
  const check = (f: number) => {
    if (!(f > 0 && f < nyq)) throw new RangeError(`corner ${f} Hz must be between 0 and ${nyq} Hz (Nyquist)`);
    return f / nyq;
  };
  // Analog prototype: n poles on the left half of the unit circle, no zeros, gain 1.
  let p: C[] = [];
  for (let m = -order + 1; m < order; m += 2) {
    const theta = (Math.PI * m) / (2 * order);
    p.push(c(-Math.cos(theta), -Math.sin(theta)));
  }
  let z: C[] = [];
  let k = 1;
  const warp = (wn: number) => 4 * Math.tan((Math.PI * wn) / 2); // fs = 2 after normalising to Nyquist
  if (spec.type === "lp") {
    const wo = warp(check(spec.f));
    p = p.map((x) => scale(x, wo));
    k *= wo ** order;
  } else if (spec.type === "hp") {
    const wo = warp(check(spec.f));
    // lp2hp: zeros and poles invert; the prototype has no zeros, so the gain is real(1 / prod(-p)).
    let prodNegP = c(1);
    for (const x of p) prodNegP = mul(prodNegP, scale(x, -1));
    k *= div(c(1), prodNegP).re;
    p = p.map((x) => div(c(wo), x));
    z = Array.from({ length: order }, () => c(0));
  } else {
    const w1 = warp(check(spec.lo));
    const w2 = warp(check(spec.hi));
    const bw = w2 - w1;
    const wo = Math.sqrt(w1 * w2);
    const pl = p.map((x) => scale(x, bw / 2));
    const root = pl.map((x) => csqrt(sub(mul(x, x), c(wo * wo))));
    p = [...pl.map((x, i) => add(x, root[i]!)), ...pl.map((x, i) => sub(x, root[i]!))];
    z = Array.from({ length: order }, () => c(0));
    k *= bw ** order;
  }
  // Bilinear transform with fs = 2 (fs2 = 4).
  const fs2 = c(4);
  let num = c(1);
  for (const x of z) num = mul(num, sub(fs2, x));
  let den = c(1);
  for (const x of p) den = mul(den, sub(fs2, x));
  k *= div(num, den).re;
  const zz = z.map((x) => div(add(fs2, x), sub(fs2, x)));
  while (zz.length < p.length) zz.push(c(-1));
  const pz = p.map((x) => div(add(fs2, x), sub(fs2, x)));
  return toSos(zz, pz, k);
}

/**
 * Groups digital zeros and poles into second-order sections: each complex-conjugate pole pair (and each pair of
 * real poles) becomes one section with two zeros. Sections are ordered with the poles furthest from the unit
 * circle first, as SciPy does, which keeps intermediate gains moderate.
 */
function toSos(z: C[], p: C[], k: number): Sos {
  const eps = 1e-10;
  const complexP = p.filter((x) => x.im > eps);
  const realP = p.filter((x) => Math.abs(x.im) <= eps).map((x) => x.re);
  const pairsP: [C, C][] = complexP.map((x) => [x, c(x.re, -x.im)]);
  realP.sort((a, b) => a - b);
  for (let i = 0; i + 1 < realP.length; i += 2) pairsP.push([c(realP[i]!), c(realP[i + 1]!)]);
  const leftoverP = realP.length % 2 === 1 ? realP[realP.length - 1]! : null;

  const complexZ = z.filter((x) => x.im > eps);
  const realZ = z.filter((x) => Math.abs(x.im) <= eps).map((x) => x.re);
  const pairsZ: [C, C][] = complexZ.map((x) => [x, c(x.re, -x.im)]);
  // Pair one zero at +1 with one at −1 when both exist (band-pass), otherwise neighbours.
  const pos = realZ.filter((x) => x > 0);
  const neg = realZ.filter((x) => x <= 0);
  while (pos.length && neg.length) pairsZ.push([c(pos.pop()!), c(neg.pop()!)]);
  const rest = [...pos, ...neg];
  for (let i = 0; i + 1 < rest.length; i += 2) pairsZ.push([c(rest[i]!), c(rest[i + 1]!)]);
  const leftoverZ = rest.length % 2 === 1 ? rest[rest.length - 1]! : null;

  const dist = (pair: [C, C]) => 1 - Math.hypot(pair[0].re, pair[0].im);
  pairsP.sort((a, b) => dist(b) - dist(a));

  const sections: number[][] = [];
  if (leftoverP !== null) sections.push([1, leftoverZ !== null ? -leftoverZ : 0, 0, 1, -leftoverP, 0]);
  for (let i = 0; i < pairsP.length; i++) {
    const [p1, p2] = pairsP[i]!;
    const zp = pairsZ[i];
    const b = zp ? [1, -(zp[0].re + zp[1].re), mul(zp[0], zp[1]).re] : [1, 0, 0];
    sections.push([...b, 1, -(p1.re + p2.re), mul(p1, p2).re]);
  }
  const sos = new Float64Array(sections.length * 6);
  sections.forEach((s, i) => sos.set(s, i * 6));
  sos[0]! *= k;
  sos[1]! *= k;
  sos[2]! *= k;
  return sos;
}

/** Steady-state initial conditions for a unit step, per section (SciPy's sosfilt_zi). */
export function sosfiltZi(sos: Sos): Float64Array {
  const ns = sos.length / 6;
  const zi = new Float64Array(ns * 2);
  let s = 1;
  for (let i = 0; i < ns; i++) {
    const [b0, b1, b2, , a1, a2] = sos.subarray(i * 6, i * 6 + 6) as unknown as number[];
    const B0 = b1! - a1! * b0!;
    const B1 = b2! - a2! * b0!;
    const z0 = (B0 + B1) / (1 + a1! + a2!);
    const z1 = B1 - a2! * z0;
    zi[2 * i] = s * z0;
    zi[2 * i + 1] = s * z1;
    s *= (b0! + b1! + b2!) / (1 + a1! + a2!);
  }
  return zi;
}

/** Filters x in place, causally, continuing from state z (2 numbers per section), which is updated. */
export function sosfiltInPlace(sos: Sos, x: Float64Array | Float32Array, z: Float64Array): void {
  const ns = sos.length / 6;
  const n = x.length;
  for (let s = 0; s < ns; s++) {
    const o = s * 6;
    const b0 = sos[o]!;
    const b1 = sos[o + 1]!;
    const b2 = sos[o + 2]!;
    const a1 = sos[o + 4]!;
    const a2 = sos[o + 5]!;
    let z0 = z[2 * s]!;
    let z1 = z[2 * s + 1]!;
    for (let i = 0; i < n; i++) {
      const xi = x[i]!;
      const y = b0 * xi + z0;
      z0 = b1 * xi - a1 * y + z1;
      z1 = b2 * xi - a2 * y;
      x[i] = y;
    }
    z[2 * s] = z0;
    z[2 * s + 1] = z1;
  }
}

/** SciPy's default sosfiltfilt pad length for these sections. */
export function defaultPadlen(sos: Sos): number {
  const ns = sos.length / 6;
  let zb = 0;
  let za = 0;
  for (let i = 0; i < ns; i++) {
    if (sos[i * 6 + 2] === 0) zb++;
    if (sos[i * 6 + 5] === 0) za++;
  }
  return 3 * (2 * ns + 1 - Math.min(zb, za));
}

/** Zero-phase filtering (SciPy's sosfiltfilt with padtype "odd"). Short inputs use a shorter pad. */
export function sosfiltfilt(sos: Sos, x: ArrayLike<number>, padlen = defaultPadlen(sos)): Float64Array<ArrayBuffer> {
  const n = x.length;
  if (n === 0) return new Float64Array(0);
  const pad = Math.min(padlen, n - 1);
  const ext = new Float64Array(n + 2 * pad);
  const x0 = x[0]!;
  const xn = x[n - 1]!;
  for (let i = 0; i < pad; i++) ext[i] = 2 * x0 - x[pad - i]!;
  for (let i = 0; i < n; i++) ext[pad + i] = x[i]!;
  for (let i = 0; i < pad; i++) ext[pad + n + i] = 2 * xn - x[n - 2 - i]!;
  const zi = sosfiltZi(sos);
  const z = new Float64Array(zi.length);
  for (let i = 0; i < zi.length; i++) z[i] = zi[i]! * ext[0]!;
  sosfiltInPlace(sos, ext, z);
  ext.reverse();
  for (let i = 0; i < zi.length; i++) z[i] = zi[i]! * ext[0]!;
  sosfiltInPlace(sos, ext, z);
  ext.reverse();
  return ext.slice(pad, pad + n);
}

/**
 * A causal filter that keeps its state between chunks (realtime appends). The first chunk starts from the steady
 * state of its first sample, so a DC offset does not ring.
 */
export class CausalFilter {
  private z: Float64Array | null = null;
  constructor(readonly sos: Sos) {}
  process(x: Float32Array | Float64Array): void {
    if (x.length === 0) return;
    if (!this.z) {
      const zi = sosfiltZi(this.sos);
      this.z = zi.map((v) => v * x[0]!);
    }
    sosfiltInPlace(this.sos, x, this.z);
  }
  reset(): void {
    this.z = null;
  }
}

/** |H(f)| of the cascade at frequency f (Hz), for tests and the filter panel's response curve. */
export function sosGain(sos: Sos, f: number, fs: number): number {
  const w = (2 * Math.PI * f) / fs;
  const e1 = c(Math.cos(-w), Math.sin(-w));
  const e2 = mul(e1, e1);
  let h = c(1);
  for (let i = 0; i < sos.length; i += 6) {
    const num = add(add(c(sos[i]!), scale(e1, sos[i + 1]!)), scale(e2, sos[i + 2]!));
    const den = add(add(c(sos[i + 3]!), scale(e1, sos[i + 4]!)), scale(e2, sos[i + 5]!));
    h = mul(h, div(num, den));
  }
  return Math.hypot(h.re, h.im);
}
