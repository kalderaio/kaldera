/**
 * Data preparation for TimeSeriesChart. The server already decimates (/v1/series?max_points=…); decimateMinMax is
 * the client-side safety net for data denser than the plot, for example after a resize.
 */

/** A series in columnar form: times in seconds since the epoch; min and max per point (equal when not decimated). */
export type ChartSeries = {
  t: Float64Array;
  min: Float64Array;
  max: Float64Array;
  decimated: boolean;
  /** Spans with no data, drawn as breaks in the line. Seconds since the epoch. */
  gaps: { start: number; end: number }[];
};

/**
 * Min/max decimation into `buckets` equal-time buckets, each keeping its first sample time, minimum and maximum, so
 * peaks survive. Returns the input unchanged when it already fits.
 */
export function decimateMinMax(s: ChartSeries, buckets: number): ChartSeries {
  const n = s.t.length;
  const b = Math.max(1, Math.floor(buckets));
  if (n <= b) return s;
  const t0 = s.t[0]!;
  const span = s.t[n - 1]! - t0 || 1;
  const outT = new Float64Array(b);
  const outMin = new Float64Array(b).fill(Infinity);
  const outMax = new Float64Array(b).fill(-Infinity);
  const used = new Uint8Array(b);
  for (let i = 0; i < n; i++) {
    let k = Math.floor(((s.t[i]! - t0) / span) * b);
    if (k >= b) k = b - 1;
    if (!used[k]) {
      used[k] = 1;
      outT[k] = s.t[i]!;
    }
    const lo = s.min[i]!;
    const hi = s.max[i]!;
    if (lo < outMin[k]!) outMin[k] = lo;
    if (hi > outMax[k]!) outMax[k] = hi;
  }
  // Compact: drop empty buckets (they are gaps in the data, already represented by s.gaps).
  let m = 0;
  for (let k = 0; k < b; k++) {
    if (!used[k]) continue;
    outT[m] = outT[k]!;
    outMin[m] = outMin[k]!;
    outMax[m] = outMax[k]!;
    m++;
  }
  return { t: outT.subarray(0, m), min: outMin.subarray(0, m), max: outMax.subarray(0, m), decimated: true, gaps: s.gaps };
}

/** uPlot's aligned data: x, then one array per series; null breaks a line. */
export type AlignedData = [number[], ...(number | null)[][]];

/**
 * Builds uPlot data. Not decimated: [t, value]. Decimated: [t, min, max], drawn as an envelope band. A null point
 * is inserted at the start of every gap, so the line breaks there instead of bridging missing data.
 */
export function toAligned(s: ChartSeries): AlignedData {
  const n = s.t.length;
  const gaps = [...s.gaps].sort((a, b) => a.start - b.start);
  const x: number[] = new Array(n + gaps.length);
  const lo: (number | null)[] = new Array(n + gaps.length);
  const hi: (number | null)[] = s.decimated ? new Array(n + gaps.length) : [];
  let g = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = s.t[i]!;
    while (g < gaps.length && gaps[g]!.start < ti) {
      // A break strictly between the previous point and this one.
      if (j > 0 && gaps[g]!.start > x[j - 1]!) {
        x[j] = gaps[g]!.start;
        lo[j] = null;
        if (s.decimated) hi[j] = null;
        j++;
      }
      g++;
    }
    x[j] = ti;
    lo[j] = s.min[i]!;
    if (s.decimated) hi[j] = s.max[i]!;
    j++;
  }
  x.length = j;
  lo.length = j;
  if (s.decimated) {
    hi.length = j;
    return [x, lo, hi];
  }
  return [x, lo];
}

/** Summary for the text alternative: range, extremes, latest value, point count. */
export type ChartSummary = { count: number; start: number; end: number; min: number; max: number; latest: number } | null;

export function summarise(s: ChartSeries | null): ChartSummary {
  if (!s || s.t.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < s.t.length; i++) {
    if (s.min[i]! < min) min = s.min[i]!;
    if (s.max[i]! > max) max = s.max[i]!;
  }
  const last = s.t.length - 1;
  return { count: s.t.length, start: s.t[0]!, end: s.t[last]!, min, max, latest: s.decimated ? (s.min[last]! + s.max[last]!) / 2 : s.min[last]! };
}

/** Maximum points to request for a plot `cssWidth` pixels wide on this display. */
export function pointBudget(cssWidth: number, dpr: number = globalThis.devicePixelRatio ?? 1): number {
  return Math.max(16, Math.round(cssWidth * Math.min(Math.max(dpr, 1), 3)));
}
