import { describe, expect, it } from "vitest";
import { backoffSeconds, ChannelBuffer, decimateColumns, resumeBackfill } from "./liveBuffer";

const T0 = 1_795_824_000; // 2026-11-28T00:00:00Z
const ramp = (n: number, from = 0) => Array.from({ length: n }, (_, i) => from + i);

function samples(buf: ChannelBuffer, from = 0, to = Infinity) {
  const out: { t: number; v: number; brk: boolean }[] = [];
  buf.forEach(from, to, (t, v, brk) => out.push({ t, v, brk }));
  return out;
}

describe("ChannelBuffer", () => {
  it("appends contiguous records without breaks", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(100));
    b.append(T0 + 1, ramp(100, 100));
    const s = samples(b);
    expect(s).toHaveLength(200);
    expect(s.some((x) => x.brk)).toBe(false);
    expect(b.end).toBeCloseTo(T0 + 2, 9);
  });

  it("breaks the line on a jump of more than 1.5 sample periods, not on jitter", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(10));
    b.append(T0 + 0.1 + 0.004, ramp(10)); // 0.4 periods late: same line
    b.append(T0 + 0.2 + 0.02, ramp(10)); // 2 periods missing: gap
    const s = samples(b);
    expect(s.filter((x) => x.brk).map((x) => x.t)).toEqual([T0 + 0.22]);
  });

  it("skips samples it already holds, so a backfilled reconnect does not duplicate data", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(100));
    expect(b.append(T0 + 0.5, ramp(100, 1000))).toBe(50);
    const s = samples(b);
    expect(s).toHaveLength(150);
    expect(s[99]!.v).toBe(99);
    expect(s[100]!.v).toBe(1050);
    expect(s.some((x) => x.brk)).toBe(false);
  });

  it("breaks after lost packets even when the next record looks continuous", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(10));
    b.markGap();
    b.append(T0 + 0.1, ramp(10));
    expect(samples(b).filter((x) => x.brk)).toHaveLength(1);
  });

  it("is a ring: the oldest samples are overwritten when full, and trimBefore drops by time", () => {
    const b = new ChannelBuffer(1, 10); // capacity 1035
    b.append(T0, ramp(2000));
    expect(b.size).toBe(b.capacity);
    const s = samples(b);
    expect(s[0]!.v).toBe(2000 - b.capacity);
    expect(s[s.length - 1]!.v).toBe(1999);
    b.trimBefore(T0 + 1990);
    expect(b.size).toBe(10);
    expect(samples(b)[0]!.t).toBe(T0 + 1990);
  });

  it("reports min, max and mean since a time", () => {
    const b = new ChannelBuffer(10, 60);
    b.append(T0, [5, -3, 8, 2]);
    expect(b.stats(T0 + 0.1)).toEqual({ count: 3, min: -3, max: 8, mean: 7 / 3 });
    expect(b.stats(T0 + 10)).toBeNull();
  });
});

describe("decimateColumns", () => {
  it("keeps one min/max point per column, and peaks survive", () => {
    const b = new ChannelBuffer(100, 60);
    const data = ramp(1000).map((i) => (i === 512 ? 9999 : i % 7));
    b.append(T0, data);
    const d = decimateColumns(b, T0, T0 + 10, 100);
    expect(d.decimated).toBe(true);
    expect(d.x.length).toBeLessThanOrEqual(101);
    expect(Math.max(...(d.max as number[]))).toBe(9999);
    expect(Math.min(...(d.min as number[]))).toBe(0);
    for (let i = 1; i < d.x.length; i++) expect(d.x[i]!).toBeGreaterThan(d.x[i - 1]!);
  });

  it("puts a null point in each gap so the line breaks there", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(100));
    b.append(T0 + 3, ramp(100));
    const d = decimateColumns(b, T0, T0 + 5, 50);
    const nulls = d.x.filter((_, i) => d.min[i] === null);
    expect(nulls).toHaveLength(1);
    expect(nulls[0]!).toBeGreaterThan(T0 + 1);
    expect(nulls[0]!).toBeLessThan(T0 + 3);
  });

  it("does not decimate when there are fewer samples than columns", () => {
    const b = new ChannelBuffer(1, 60);
    b.append(T0, [1, 2, 3]);
    const d = decimateColumns(b, T0, T0 + 60, 600);
    expect(d.decimated).toBe(false);
    expect(d.min).toEqual([1, 2, 3]);
  });

  it("aligns columns to absolute time, so scrolling the window does not change the envelope", () => {
    const b = new ChannelBuffer(100, 60);
    b.append(T0, ramp(3000).map((i) => Math.sin(i / 3)));
    const a = decimateColumns(b, T0 + 5, T0 + 25, 200);
    const c = decimateColumns(b, T0 + 5.03, T0 + 25.03, 200);
    // Same column grid: every interior point of one is a point of the other.
    const inner = a.x.slice(2, -2);
    for (const x of inner) expect(c.x).toContain(x);
  });

  it("handles a full view (12 channels × 100 Hz × 10 min = 720k samples) well inside a frame budget", () => {
    const bufs = Array.from({ length: 12 }, () => new ChannelBuffer(100, 600));
    const rec = Float64Array.from({ length: 400 }, (_, i) => Math.sin(i));
    for (const b of bufs) for (let k = 0; k < 600 * 100; k += 400) b.append(T0 + k / 100, rec);
    let points = 0;
    for (const b of bufs) points += decimateColumns(b, T0, T0 + 600, 1600).x.length;
    expect(points).toBeLessThanOrEqual(12 * 1601);
    // About 10 ms on a laptop; median of 5 runs and a bound about 50× that, so a loaded machine does not fail it.
    const ms = medianMs(() => {
      for (const b of bufs) decimateColumns(b, T0, T0 + 600, 1600);
    });
    expect(ms).toBeLessThan(500);
  });
});

describe("reconnect policy", () => {
  it("backs off exponentially from 1 s to 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(backoffSeconds)).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  });

  it("asks for the time since the last sample, capped at the window", () => {
    expect(resumeBackfill(null, T0, 300)).toBe(300);
    expect(resumeBackfill(T0 - 12.2, T0, 300)).toBe(14);
    expect(resumeBackfill(T0 - 4000, T0, 300)).toBe(300);
    expect(resumeBackfill(T0, T0, 300)).toBe(1);
  });
});

describe("StripDecimator", () => {
  it("matches a full decimation while data arrives and the window scrolls, gaps included", async () => {
    const { StripDecimator } = await import("./liveBuffer");
    const b = new ChannelBuffer(100, 120);
    const d = new StripDecimator();
    let t = T0;
    for (let frame = 0; frame < 200; frame++) {
      const n = 3 + (frame % 5);
      if (frame === 90) t += 2.5; // a gap
      b.append(t, Array.from({ length: n }, (_, k) => Math.round(Math.sin((t + k / 100) * 7) * 1000)));
      if (frame === 140) b.markGap();
      t += n / 100;
      const end = t;
      const start = end - 6;
      b.trimBefore(start - 1);
      const inc = d.update(b, start, end, 300);
      const full = decimateColumns(b, start, end, 300);
      // Interior points agree; the leftmost column may differ (it was complete before part of it scrolled out).
      const key = (s: { x: number[]; min: (number | null)[]; max: (number | null)[] }) =>
        s.x.map((x, i) => `${x.toFixed(6)}:${s.min[i]}:${s.max[i]}`).filter((_, i, a) => i > 1 && i < a.length - 1);
      const a = key(inc);
      const z = key(full);
      const tail = Math.min(a.length, z.length) - 1; // the decimator keeps one extra point left of the window
      if (frame < 20) continue;
      expect(tail).toBeGreaterThan(10);
      expect(a.slice(-tail)).toEqual(z.slice(-tail));
    }
  });

  it("does per-frame work proportional to the new samples, not the window", async () => {
    const { StripDecimator } = await import("./liveBuffer");
    const bufs = Array.from({ length: 48 }, () => new ChannelBuffer(100, 600));
    const decs = bufs.map(() => new StripDecimator());
    const rec = Float64Array.from({ length: 400 }, (_, i) => Math.sin(i));
    for (const b of bufs) for (let k = 0; k < 600 * 100; k += 400) b.append(T0 + k / 100, rec);
    // A full pass over every strip (the first frame), for comparison.
    const full = medianMs(() => bufs.forEach((b) => new StripDecimator().update(b, T0, T0 + 600, 1400)), 3);
    bufs.forEach((b, i) => decs[i]!.update(b, T0, T0 + 600, 1400));
    let f = 0;
    const perFrame = medianMs(() => {
      f++;
      const end = T0 + 600 + f / 60;
      bufs.forEach((b, i) => {
        b.append(end - 2 / 100, [1, 2]);
        decs[i]!.update(b, end - 600, end, 1400);
      });
    }, 15);
    // The property: an incremental frame costs a small fraction of a full pass (about 1% on a laptop; work
    // proportional to the window would cost about the same). The absolute bound is a generous backstop.
    expect(perFrame).toBeLessThan(full / 5);
    expect(perFrame).toBeLessThan(250);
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
