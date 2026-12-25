/**
 * Normalised cross-correlation of a template against a longer window, with the peak refined to a fraction of a
 * sample by a parabola through the best lag and its neighbours.
 */

export type Lag = {
  /** Samples: a[i] matches b[maxLag + i + lag]. */
  lag: number;
  cc: number;
};

/**
 * The lag of the best (positive) correlation of `a` (n samples) within `b` (n + 2·maxLag samples, `a` at zero lag
 * starting at b[maxLag]). Null when a window is flat or too short.
 */
export function xcorrLag(a: ArrayLike<number>, b: ArrayLike<number>, maxLag: number): Lag | null {
  const n = a.length;
  if (n < 4 || b.length < n + 2 * maxLag || maxLag < 1) return null;
  let ma = 0;
  for (let i = 0; i < n; i++) ma += a[i]!;
  ma /= n;
  const za = new Float64Array(n);
  let ea = 0;
  for (let i = 0; i < n; i++) {
    za[i] = a[i]! - ma;
    ea += za[i]! * za[i]!;
  }
  if (!(ea > 0)) return null;
  const cc = new Float64Array(2 * maxLag + 1);
  for (let k = -maxLag; k <= maxLag; k++) {
    const o = maxLag + k;
    let mb = 0;
    for (let i = 0; i < n; i++) mb += b[o + i]!;
    mb /= n;
    let dot = 0;
    let eb = 0;
    for (let i = 0; i < n; i++) {
      const v = b[o + i]! - mb;
      dot += za[i]! * v;
      eb += v * v;
    }
    cc[k + maxLag] = eb > 0 ? dot / Math.sqrt(ea * eb) : 0;
  }
  let best = 0;
  for (let j = 1; j < cc.length; j++) if (cc[j]! > cc[best]!) best = j;
  const c0 = cc[best]!;
  let delta = 0;
  let peak = c0;
  if (best > 0 && best < cc.length - 1) {
    const cm = cc[best - 1]!;
    const cp = cc[best + 1]!;
    const den = cm - 2 * c0 + cp;
    if (den < 0) {
      delta = Math.max(-0.5, Math.min(0.5, (0.5 * (cm - cp)) / den));
      peak = c0 - 0.25 * (cm - cp) * delta;
    }
  }
  return { lag: best - maxLag + delta, cc: Math.min(1, peak) };
}

/** The weighted median of values (weights > 0); null for none. */
export function weightedMedian(values: number[], weights: number[]): number | null {
  const xs = values.map((v, i) => ({ v, w: Math.max(0, weights[i] ?? 0) })).filter((x) => x.w > 0 && Number.isFinite(x.v));
  if (xs.length === 0) return null;
  xs.sort((p, q) => p.v - q.v);
  const half = xs.reduce((s, x) => s + x.w, 0) / 2;
  let acc = 0;
  for (const x of xs) {
    acc += x.w;
    if (acc >= half) return x.v;
  }
  return xs[xs.length - 1]!.v;
}
