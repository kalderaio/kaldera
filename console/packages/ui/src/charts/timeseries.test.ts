import { describe, expect, it } from "vitest";
import { decimateMinMax, pointBudget, summarise, toAligned, type ChartSeries } from "./timeseries";

function synth(n: number): ChartSeries {
  const t = new Float64Array(n);
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    t[i] = 1_764_288_000 + i / 100; // 100 Hz
    v[i] = Math.sin(i / 50) * 1000 + (i === Math.floor(n / 2) ? 1e6 : 0); // one large spike in the middle
  }
  return { t, min: v, max: v, decimated: false, gaps: [] };
}

describe("decimateMinMax", () => {
  it("keeps every peak and never exceeds the bucket count", () => {
    const s = synth(100_000);
    const d = decimateMinMax(s, 1_000);
    expect(d.t.length).toBeLessThanOrEqual(1_000);
    expect(Math.max(...d.max)).toBe(1e6 + Math.sin(50_000 / 50) * 1000); // the spike survives
    expect(d.decimated).toBe(true);
  });
  it("returns small series unchanged", () => {
    const s = synth(500);
    expect(decimateMinMax(s, 1_000)).toBe(s);
  });
});

describe("toAligned", () => {
  it("breaks the line at gaps", () => {
    const s: ChartSeries = {
      t: Float64Array.from([0, 1, 2, 10, 11]),
      min: Float64Array.from([1, 2, 3, 4, 5]),
      max: Float64Array.from([1, 2, 3, 4, 5]),
      decimated: false,
      gaps: [{ start: 2.5, end: 9.5 }],
    };
    const [x, y] = toAligned(s);
    expect(x).toEqual([0, 1, 2, 2.5, 10, 11]);
    expect(y).toEqual([1, 2, 3, null, 4, 5]);
  });
  it("gives an envelope for decimated data", () => {
    const s: ChartSeries = { t: Float64Array.from([0, 1]), min: Float64Array.from([-1, -2]), max: Float64Array.from([1, 2]), decimated: true, gaps: [] };
    expect(toAligned(s)).toEqual([[0, 1], [-1, -2], [1, 2]]);
  });
});

describe("summarise and budget", () => {
  it("summarises range, extremes and latest", () => {
    const s = summarise({ t: Float64Array.from([5, 6, 7]), min: Float64Array.from([3, -2, 9]), max: Float64Array.from([3, -2, 9]), decimated: false, gaps: [] });
    expect(s).toEqual({ count: 3, start: 5, end: 7, min: -2, max: 9, latest: 9 });
    expect(summarise(null)).toBeNull();
  });
  it("requests about one point per device pixel, capped at 3x", () => {
    expect(pointBudget(800, 2)).toBe(1600);
    expect(pointBudget(800, 4)).toBe(2400);
    expect(pointBudget(800, 0.5)).toBe(800);
  });
});

// Performance budget: one million points (≈ 2.8 h of 100 Hz data) must reduce quickly, so the main thread stays
// free when a client receives undecimated data. About 10–20 ms (decimation) and 1–3 ms (toAligned) on an M-series laptop.
describe("performance", () => {
  it("decimates 1,000,000 points to 2,000 and prepares them, far inside the budget", () => {
    const s = synth(1_000_000);
    let d = decimateMinMax(s, 2_000);
    let aligned = toAligned(d);
    expect(d.t.length).toBeLessThanOrEqual(2_000);
    expect(aligned[0].length).toBe(d.t.length);
    // Median of 3 runs, with bounds about 25× the measured cost, so a loaded CI machine does not fail it.
    const dec = medianMs(() => (d = decimateMinMax(s, 2_000)), 3);
    const prep = medianMs(() => (aligned = toAligned(d)), 3);
    expect(dec).toBeLessThan(500);
    expect(prep).toBeLessThan(100);
    const [t0, t1, t2] = [0, dec, dec + prep];
    console.info(`decimate 1M → ${d.t.length}: ${(t1 - t0).toFixed(1)} ms; toAligned: ${(t2 - t1).toFixed(1)} ms (medians)`);
  });
});

/** Median wall-clock time of `runs` calls, in ms: one slow run on a loaded machine does not decide the result. */
function medianMs(fn: () => void, runs = 5): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]!;
}
