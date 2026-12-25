import { describe, expect, it } from "vitest";
import { buildTrace } from "./chart/trace";
import { transferables, WaveEngine } from "./engine";
import { encodeEnvelope, encodeWaveform } from "./format";

// The chart time budgets, checked here with margin for slow CI machines (the browser numbers are reported by the
// demo): a pan or zoom frame under 8 ms for 12 tracks of 30 minutes at 100 Hz, a live append under 2 ms.

const T0 = Date.UTC(2026, 10, 28, 0, 0);

function noise(n: number, seed: number): Int32Array {
  const out = new Int32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = Math.round(2000 * Math.sin(i / 37) + ((s >>> 8) % 2001) - 1000);
  }
  return out;
}

function counter() {
  let ops = 0;
  return { moveTo: () => ops++, lineTo: () => ops++, get ops() { return ops; } };
}

describe("engine", () => {
  it("loads raw samples, filters on demand and caches the filtered copy", () => {
    const e = new WaveEngine();
    const r = e.loadWaveform("k", encodeWaveform([{ startMs: T0, sampleRate: 100, samples: noise(6000, 1) }]));
    expect(r).toMatchObject({ segments: 1, samples: 6000, startMs: T0, endMs: T0 + 60_000 });
    const raw = e.view([{ key: "k" }], { t0: T0, t1: T0 + 60_000, width: 600 });
    const f = e.view([{ key: "k", filter: "bp:1:10" }], { t0: T0, t1: T0 + 60_000, width: 600 });
    expect(raw.tracks[0]!.kind).toBe("minmax");
    expect(f.tracks[0]!.kind).toBe("minmax");
    // The band-pass removes the slow sine: the filtered range is much smaller than the raw one.
    const span = (x: [number, number] | null) => (x ? x[1] - x[0] : 0);
    expect(span(f.extents[0]!)).toBeLessThan(span(raw.extents[0]!) * 0.6);
    expect(e.segments("k", "bp:1:10")).toBe(e.segments("k", "bp:1:10"));
  });

  it("folds live samples into envelope buckets and keeps the archive tiles", () => {
    const e = new WaveEngine();
    e.loadEnvelope("h", encodeEnvelope({ startMs: T0, bucketMs: 1000, min: [-5, -6], max: [5, 6] }));
    e.appendLive("h", T0 + 2000, 100, Float32Array.from({ length: 300 }, (_, i) => (i === 150 ? 900 : 1)), undefined, 1000);
    const segs = e.segments("h");
    expect(segs).toHaveLength(2);
    const rows = e.rows("h", [{ start: T0, end: T0 + 5000 }], 5);
    const v = rows.rows[0]!;
    expect(v.kind).toBe("minmax");
    if (v.kind !== "minmax") return;
    expect(Array.from(v.max)).toEqual([5, 6, 1, 900, 1]);
    expect(Number.isNaN(v.min[4]!)).toBe(false);
  });

  it("previews an amplitude in µm from a velocity sensor's counts", () => {
    const e = new WaveEngine();
    const gain = 1e9; // counts per m/s
    const A = 2e-6; // 2 µm/s at 5 Hz → 2/(2π·5) µm of displacement
    const n = 6000;
    const counts = Int32Array.from({ length: n }, (_, i) => Math.round(A * gain * Math.sin((2 * Math.PI * 5 * i) / 100)));
    e.loadWaveform("m", encodeWaveform([{ startMs: T0, sampleRate: 100, samples: counts }]));
    const p = e.measure("m", T0 + 20_000, T0 + 40_000, gain, "M/S")!;
    expect(p.unit).toBe("µm");
    expect(p.value).toBeCloseTo((A * 1e6) / (2 * Math.PI * 5), 2);
    const c = e.measure("m", T0 + 20_000, T0 + 40_000, 0, "")!;
    expect(c.unit).toBe("counts");
    expect(c.value).toBeCloseTo(A * gain, -1);
  });
});

describe("worker transfer", () => {
  it("lists buffers to transfer where SharedArrayBuffer does not exist (pages without cross-origin isolation)", () => {
    const g = globalThis as { SharedArrayBuffer?: unknown };
    const saved = g.SharedArrayBuffer;
    delete g.SharedArrayBuffer;
    try {
      const a = new Float32Array(4);
      expect(transferables({ tracks: [{ min: a, max: new Float32Array(4) }], again: a })).toHaveLength(2);
    } finally {
      g.SharedArrayBuffer = saved;
    }
  });
});

describe("budgets", () => {
  it("12 tracks × 30 min at 100 Hz: view query and path build per frame", () => {
    const e = new WaveEngine();
    const n = 30 * 60 * 100;
    const loadStart = performance.now();
    for (let k = 0; k < 12; k++) e.loadWaveform(`t${k}`, encodeWaveform([{ startMs: T0, sampleRate: 100, samples: noise(n, k + 1) }]));
    const loadMs = performance.now() - loadStart;
    const tracks = Array.from({ length: 12 }, (_, k) => ({ key: `t${k}` }));
    const columns = 1600 * 2; // a 1600 px plot at DPR 2
    const frames: number[] = [];
    let maxOps = 0;
    for (let f = 0; f < 30; f++) {
      const s = performance.now();
      // Pan across the window and zoom between 30 min and 2 min.
      const span = 30 * 60_000 * (1 - f / 32);
      const t0 = T0 + (f / 30) * (30 * 60_000 - span);
      const res = e.view(tracks, { t0, t1: t0 + span, width: columns });
      const ctx = counter();
      for (const v of res.tracks) buildTrace(ctx, { view: v, left: 100, width: 1600, columns, cy: 50, centre: 0, k: 0.01, clip: 40 });
      frames.push(performance.now() - s);
      maxOps = Math.max(maxOps, ctx.ops);
    }
    frames.sort((a, b) => a - b);
    const median = frames[15]!;
    console.info(`[budget] load 12×180k samples: ${loadMs.toFixed(0)} ms; frame median ${median.toFixed(2)} ms, worst ${frames[29]!.toFixed(2)} ms (budget 8 ms)`);
    // O(pixels): drawing 2.16 M samples costs at most two path operations per column and track.
    expect(maxOps).toBeLessThanOrEqual(12 * columns * 2);
    // Wall-clock budgets depend on the machine and its load; a performance job sets WAVECHARTS_BUDGET=1.
    if (process.env.WAVECHARTS_BUDGET === "1") expect(median).toBeLessThan(8);
  });

  it("a 24-hour helicorder of 48 rows from 1 s envelope tiles", () => {
    const e = new WaveEngine();
    const rows = Array.from({ length: 48 }, (_, i) => ({ start: T0 + i * 1800_000, end: T0 + (i + 1) * 1800_000 }));
    for (const r of rows) {
      const min = Float32Array.from({ length: 1800 }, (_, i) => -100 - (i % 13));
      const max = Float32Array.from({ length: 1800 }, (_, i) => 100 + (i % 17));
      e.loadEnvelope("heli", encodeEnvelope({ startMs: r.start, bucketMs: 1000, min, max }));
    }
    const s = performance.now();
    const res = e.rows("heli", rows, 3200);
    const ms = performance.now() - s;
    console.info(`[budget] 48 helicorder rows at 3200 columns: ${ms.toFixed(1)} ms; scale ±${res.halfRange}`);
    expect(res.rows.every((r) => r.kind === "minmax")).toBe(true);
    expect(res.halfRange).toBeGreaterThan(100);
    if (process.env.WAVECHARTS_BUDGET === "1") expect(ms).toBeLessThan(100);
  });

  it("a live append of one second at 100 Hz", () => {
    const e = new WaveEngine();
    const rec = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i));
    e.appendLive("live", T0, 100, rec, "bp:0.5:15", 1000);
    const times: number[] = [];
    for (let k = 1; k <= 200; k++) {
      const s = performance.now();
      e.appendLive("live", T0 + k * 1000, 100, rec, "bp:0.5:15", 1000);
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    console.info(`[budget] live append median ${times[100]!.toFixed(3)} ms (budget 2 ms)`);
    if (process.env.WAVECHARTS_BUDGET === "1") expect(times[100]!).toBeLessThan(2);
    expect(times[100]!).toBeLessThan(50);
  });
});
