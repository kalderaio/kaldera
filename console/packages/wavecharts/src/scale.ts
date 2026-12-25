/**
 * Amplitude scaling without sorting: robust ranges found by selection (Wirth's selection, O(n) on average).
 */

/** The k-th smallest value (0-based) of the first n entries of a, which is reordered (Wirth's selection). */
export function selectKth(a: Float32Array | Float64Array, k: number, n = a.length): number {
  let l = 0;
  let m = n - 1;
  while (l < m) {
    const x = a[k]!;
    let i = l;
    let j = m;
    do {
      while (a[i]! < x) i++;
      while (x < a[j]!) j--;
      if (i <= j) {
        swap(a, i, j);
        i++;
        j--;
      }
    } while (i <= j);
    if (j < k) l = i;
    if (k < i) m = j;
  }
  return a[k]!;
}

function swap(a: Float32Array | Float64Array, i: number, j: number): void {
  const t = a[i]!;
  a[i] = a[j]!;
  a[j] = t;
}

/** The q-quantile (0..1) of the finite values in a, without changing a; NaN when there are none. */
export function quantile(a: ArrayLike<number>, q: number): number {
  const tmp = new Float64Array(a.length);
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i]!;
    if (Number.isFinite(v)) tmp[n++] = v;
  }
  if (n === 0) return NaN;
  return selectKth(tmp, Math.min(n - 1, Math.max(0, Math.round(q * (n - 1)))), n);
}

/** Rows, counted back from the newest with data, whose background noise sets the helicorder's gain. */
export const SCALE_ROWS = 8;
/** The gain puts the background noise at about a quarter of a row's half-height, so events stand out. */
export const NOISE_FRACTION = 0.25;

/**
 * One amplitude for a whole helicorder, set the way an analyst sets a drum's gain: from the background
 * noise now. Per row the noise is the median of |envelope − row centre| (an event in the row does not move it); the
 * gain comes from the median of that over the newest SCALE_ROWS rows with data, so a loud hour earlier in the day
 * neither shrinks the current rows nor is shrunk itself: it clips (configurable). Rows are oldest first.
 * Returns NaN when no row has data.
 */
export function helicorderScale(rows: { min: Float32Array; max: Float32Array }[]): { halfRange: number; centres: number[] } {
  const noise: number[] = [];
  const centres: number[] = [];
  for (const r of rows) {
    const mid = rowCentre(r.min, r.max);
    centres.push(mid);
    if (!Number.isFinite(mid)) {
      noise.push(NaN);
      continue;
    }
    const dev = new Float64Array(r.min.length * 2);
    let n = 0;
    for (let i = 0; i < r.min.length; i++) {
      const lo = r.min[i]!;
      const hi = r.max[i]!;
      if (lo === lo) dev[n++] = Math.abs(lo - mid);
      if (hi === hi) dev[n++] = Math.abs(hi - mid);
    }
    noise.push(n > 0 ? selectKth(dev, n >> 1, n) : NaN);
  }
  const recent: number[] = [];
  for (let i = noise.length - 1; i >= 0 && recent.length < SCALE_ROWS; i--) {
    if (Number.isFinite(noise[i]!) && noise[i]! > 0) recent.push(noise[i]!);
  }
  if (recent.length === 0) return { halfRange: NaN, centres };
  const arr = Float64Array.from(recent);
  return { halfRange: selectKth(arr, arr.length >> 1) / NOISE_FRACTION, centres };
}

/** The row's centre: the median of column midpoints, robust to an event at one end of the row. */
export function rowCentre(min: Float32Array, max: Float32Array): number {
  const mids = new Float64Array(min.length);
  let n = 0;
  for (let i = 0; i < min.length; i++) {
    const lo = min[i]!;
    const hi = max[i]!;
    if (lo === lo && hi === hi) mids[n++] = (lo + hi) / 2;
  }
  return n === 0 ? NaN : selectKth(mids, n >> 1, n);
}

/** Robust centre and half-range of a seismogram trace's per-pixel envelope (the median and the max deviation). */
export function traceExtent(min: Float32Array, max: Float32Array): { centre: number; half: number } | null {
  const centre = rowCentre(min, max);
  if (!Number.isFinite(centre)) return null;
  let half = 0;
  for (let i = 0; i < min.length; i++) {
    const lo = min[i]!;
    const hi = max[i]!;
    if (lo === lo && Math.abs(lo - centre) > half) half = Math.abs(lo - centre);
    if (hi === hi && Math.abs(hi - centre) > half) half = Math.abs(hi - centre);
  }
  return { centre, half: half || 1 };
}
