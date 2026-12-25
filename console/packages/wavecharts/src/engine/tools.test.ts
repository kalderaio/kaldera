import { describe, expect, it } from "vitest";
import { encodeWaveform } from "../format";
import { WaveEngine } from "./WaveEngine";

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const RATE = 100;
const N = "FDSN:XX_ST01_00_H_H_N";
const E = "FDSN:XX_ST01_00_H_H_E";

const pulse = (i: number, at: number) => Math.exp(-(((i - at * RATE) / (0.25 * RATE)) ** 2)) * Math.sin((2 * Math.PI * 4 * (i - at * RATE)) / RATE);

function load(e: WaveEngine, key: string, f: (i: number) => number, start = T0, n = 60 * RATE): void {
  e.loadWaveform(key, encodeWaveform([{ startMs: start, sampleRate: RATE, samples: Int32Array.from({ length: n }, (_, i) => Math.round(1000 * f(i))) }]));
}

describe("analysis tools in the worker", () => {
  it("aligns a pick window on a reference event by cross-correlation", async () => {
    const e = new WaveEngine();
    // The reference event's pulse at 20 s; the event being picked has the same pulse at 30.137 s.
    load(e, "ref", (i) => pulse(i, 20));
    load(e, "cur", (i) => pulse(i, 30.137));
    const pick = T0 + 30_000;
    const [r] = (await e.handle({
      op: "toolXcorr",
      pairs: [{ ref: { key: "ref", t0: T0 + 19_500, t1: T0 + 21_000 }, key: "cur", t0: pick - 500, maxLagMs: 400 }],
    })) as ({ shiftMs: number; cc: number } | null)[];
    expect(r!.shiftMs).toBeCloseTo(137, -1);
    expect(r!.cc).toBeGreaterThan(0.98);
  });

  it("rotates horizontals to radial and transverse as derived data", async () => {
    const e = new WaveEngine();
    const baz = 60;
    const away = ((baz + 180) * Math.PI) / 180;
    load(e, `seis|${N}`, (i) => pulse(i, 30) * Math.cos(away));
    load(e, `seis|${E}`, (i) => pulse(i, 30) * Math.sin(away));
    const res = (await e.handle({ op: "toolRotate", request: { h1: { key: `seis|${N}`, sid: N }, h2: { key: `seis|${E}`, sid: E }, backAzimuth: baz, out: { r: "seis|R", t: "seis|T" } } })) as { status: string; assumedOrientation: boolean };
    expect(res).toEqual({ status: "ok", assumedOrientation: true });
    const r = e.data.get("seis|R")![0]!.values().min;
    const t = e.data.get("seis|T")![0]!.values().min;
    let rmax = 0;
    let tmax = 0;
    for (let i = 0; i < r.length; i++) {
      rmax = Math.max(rmax, Math.abs(r[i]!));
      tmax = Math.max(tmax, Math.abs(t[i]!));
    }
    expect(rmax).toBeGreaterThan(900);
    expect(tmax).toBeLessThan(2);
  });

  it("returns snippets at unit peak and runs the focal search", async () => {
    const e = new WaveEngine();
    load(e, "a", (i) => 3 * pulse(i, 10));
    const [s] = (await e.handle({ op: "toolSnippets", items: [{ key: "a", t0: T0 + 9_000, t1: T0 + 11_000 }], points: 100 })) as ({ y: Float32Array } | null)[];
    expect(s!.y.length).toBeLessThanOrEqual(100);
    expect(Math.max(...Array.from(s!.y, Math.abs))).toBeCloseTo(1, 5);
    const f = await e.handle({ op: "toolFocal", motions: [], options: {} });
    expect(f).toBeNull();
  });

  it("measures the coda end on held counts", async () => {
    const e = new WaveEngine();
    let seed = 3;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
    load(e, "c", (i) => noise() + (i >= 40 * RATE ? Math.exp(-(i / RATE - 40) / 4) * Math.sin(i * 0.4) : 0), T0, 120 * RATE);
    const [r] = (await e.handle({ op: "toolCoda", requests: [{ key: "c", onset: T0 + 40_000, eventStart: T0 + 40_000, eventEnd: T0 + 50_000, settings: { k: 2, smooth_s: 1, quiet_s: 5, noise_s: 20, max_s: 60, band: [1, 20] } }] })) as ({ durationS: number } | null)[];
    expect(r!.durationS).toBeGreaterThan(5);
    expect(r!.durationS).toBeLessThan(40);
  });
});
