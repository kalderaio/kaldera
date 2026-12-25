import type { Observation } from "@openkaldera/sdk";
import type { ChartSeries } from "@openkaldera/ui";

/**
 * Observations to the chart's columnar form. A jump of more than five median sample intervals is a gap, drawn as
 * a break in the line rather than a straight segment across missing data.
 */
export function toSeries(rows: Observation[]): ChartSeries | null {
  if (rows.length === 0) return null;
  const n = rows.length;
  const t = new Float64Array(n);
  const v = new Float64Array(n);
  rows.forEach((o, i) => {
    t[i] = Date.parse(o.time) / 1000;
    v[i] = o.value;
  });
  const gaps: { start: number; end: number }[] = [];
  if (n > 2) {
    const dts = Array.from({ length: n - 1 }, (_, i) => t[i + 1]! - t[i]!).sort((a, b) => a - b);
    const median = dts[Math.floor(dts.length / 2)]!;
    for (let i = 0; i < n - 1; i++) if (median > 0 && t[i + 1]! - t[i]! > 5 * median) gaps.push({ start: t[i]!, end: t[i + 1]! });
  }
  return { t, min: v, max: v, decimated: false, gaps };
}

export type Summary = { latest: number; latestAt: string; min: number; max: number; mean: number; gaps: number };

/** The latest value, the range and mean, and the number of gaps (as the chart draws them), or null for no rows. */
export function summarise(rows: Observation[], series: ChartSeries | null): Summary | null {
  if (rows.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const o of rows) {
    if (o.value < min) min = o.value;
    if (o.value > max) max = o.value;
    sum += o.value;
  }
  const last = rows[rows.length - 1]!;
  return { latest: last.value, latestAt: last.time, min, max, mean: sum / rows.length, gaps: series?.gaps.length ?? 0 };
}
