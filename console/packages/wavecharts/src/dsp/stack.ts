/**
 * Stacking traces aligned on anchors (picks, or picks refined by cross-correlation against the stack): linear, or
 * phase-weighted (Schimmel and Paulssen 1997), where the linear stack is scaled by the coherence of the
 * instantaneous phases, |mean(exp(iφ))|^ν, so incoherent noise is suppressed and coherent arrivals kept.
 */
import { cfft, nextPow2 } from "./fft";
import { xcorrLag } from "./xcorr";

/** Samples from `start` (ms) at `rate` Hz. */
export type StackInput = { y: ArrayLike<number>; start: number; rate: number };

export type StackMethod = "linear" | "pws";

export type StackOptions = {
  /** Window around each anchor, ms before and after. */
  pre: number;
  post: number;
  /** Output rate; the lowest input rate by default. */
  rate?: number;
  method?: StackMethod;
  /** The phase stack's exponent ν. */
  power?: number;
  /** Scale each window to unit peak first, so one loud trace does not dominate. */
  normalize?: boolean;
  /** Refine the anchors by cross-correlation against the stack, within ±maxLagMs. */
  align?: "anchors" | "cc";
  maxLagMs?: number;
};

export type StackResult = {
  rate: number;
  /** Time of the first sample relative to the anchors, ms (−pre). */
  t0: number;
  stack: Float64Array;
  linear: Float64Array;
  coherence: Float64Array;
  /** Per input: the shift added to its anchor (ms), the correlation with the stack, and its aligned window. */
  shiftsMs: number[];
  cc: (number | null)[];
  windows: (Float64Array | null)[];
  used: number;
};

/** The trace resampled linearly at t0 + i / rate (ms), n samples; null when the window is not covered. */
export function windowAt(tr: StackInput, t0: number, n: number, rate: number): Float64Array | null {
  const out = new Float64Array(n);
  const len = tr.y.length;
  for (let i = 0; i < n; i++) {
    const p = ((t0 + (i * 1000) / rate - tr.start) * tr.rate) / 1000;
    const a = Math.floor(p);
    if (a < 0 || a > len - 1 || (a === len - 1 && p > a + 1e-9)) return null;
    const f = p - a;
    out[i] = f > 0 ? tr.y[a]! * (1 - f) + tr.y[a + 1]! * f : tr.y[a]!;
  }
  return out;
}

/** The instantaneous phase of x, from its analytic signal. */
export function instantaneousPhase(x: ArrayLike<number>): Float64Array {
  const n = x.length;
  const m = nextPow2(Math.max(2, n));
  const re = new Float64Array(m);
  const im = new Float64Array(m);
  for (let i = 0; i < n; i++) re[i] = x[i]!;
  cfft(re, im);
  for (let k = 1; k < m / 2; k++) {
    re[k]! *= 2;
    im[k]! *= 2;
  }
  for (let k = m / 2 + 1; k < m; k++) {
    re[k] = 0;
    im[k] = 0;
  }
  cfft(re, im, true);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.atan2(im[i]! / m, re[i]! / m);
  return out;
}

function demeanScale(w: Float64Array, normalize: boolean): Float64Array {
  let m = 0;
  for (let i = 0; i < w.length; i++) m += w[i]!;
  m /= w.length || 1;
  let peak = 0;
  for (let i = 0; i < w.length; i++) {
    w[i]! -= m;
    peak = Math.max(peak, Math.abs(w[i]!));
  }
  if (normalize && peak > 0) for (let i = 0; i < w.length; i++) w[i]! /= peak;
  return w;
}

/** Linear and phase-weighted stacks of equal-length windows. */
export function stackWindows(windows: ArrayLike<number>[], method: StackMethod = "linear", power = 2): { stack: Float64Array; linear: Float64Array; coherence: Float64Array } {
  const n = windows[0]?.length ?? 0;
  const linear = new Float64Array(n);
  const coherence = new Float64Array(n).fill(1);
  if (windows.length === 0) return { stack: linear, linear, coherence };
  for (const w of windows) for (let i = 0; i < n; i++) linear[i]! += w[i]! / windows.length;
  if (method === "linear") return { stack: linear, linear, coherence };
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  for (const w of windows) {
    const ph = instantaneousPhase(w);
    for (let i = 0; i < n; i++) {
      cr[i]! += Math.cos(ph[i]!);
      ci[i]! += Math.sin(ph[i]!);
    }
  }
  const stack = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    coherence[i] = Math.hypot(cr[i]!, ci[i]!) / windows.length;
    stack[i] = linear[i]! * coherence[i]! ** power;
  }
  return { stack, linear, coherence };
}

export function stackTraces(traces: StackInput[], anchors: number[], opts: StackOptions): StackResult {
  const rate = opts.rate ?? Math.min(...traces.map((t) => t.rate));
  const n = Math.max(2, Math.round(((opts.pre + opts.post) * rate) / 1000) + 1);
  const normalize = opts.normalize ?? true;
  const shiftsMs = traces.map(() => 0);
  const cc: (number | null)[] = traces.map(() => null);
  const cut = (i: number) => {
    const w = windowAt(traces[i]!, anchors[i]! + shiftsMs[i]! - opts.pre, n, rate);
    return w && demeanScale(w, normalize);
  };
  let windows = traces.map((_, i) => cut(i));
  if (opts.align === "cc" && opts.maxLagMs && opts.maxLagMs > 0) {
    const maxLag = Math.max(1, Math.round((opts.maxLagMs * rate) / 1000));
    for (let iter = 0; iter < 3; iter++) {
      const ok = windows.filter((w): w is Float64Array => !!w);
      if (ok.length < 2) break;
      const ref = stackWindows(ok).linear;
      traces.forEach((tr, i) => {
        const wide = windowAt(tr, anchors[i]! + shiftsMs[i]! - opts.pre - (maxLag * 1000) / rate, n + 2 * maxLag, rate);
        const l = wide && xcorrLag(ref, wide, maxLag);
        if (!l) return;
        cc[i] = l.cc;
        shiftsMs[i] = Math.max(-opts.maxLagMs!, Math.min(opts.maxLagMs!, shiftsMs[i]! + (l.lag * 1000) / rate));
      });
      windows = traces.map((_, i) => cut(i));
    }
  }
  const ok = windows.filter((w): w is Float64Array => !!w);
  const s = stackWindows(ok, opts.method ?? "linear", opts.power ?? 2);
  return { rate, t0: -opts.pre, ...s, shiftsMs, cc, windows, used: ok.length };
}
