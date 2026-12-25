import { describe, expect, it } from "vitest";
import { encodeWaveform } from "../format";
import type { WorkbenchTrace } from "./workbench";
import type { WorkbenchStack, WorkbenchStaLta } from "./signal";
import { WaveEngine } from "./WaveEngine";

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const RATE = 100;
const N = 120 * RATE;

/** Two minutes of noise with an event at 90 s (shifted per station), plus 50 Hz hum on the first. */
function engine(): WaveEngine {
  const e = new WaveEngine();
  let s = 1;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2;
  [0, 120, -80].forEach((shift, k) => {
    const on = 90 * RATE + (shift * RATE) / 1000;
    const x = Int32Array.from({ length: N }, (_, i) => {
      const ev = i >= on ? 3000 * Math.exp(-(i - on) / (1.5 * RATE)) * Math.sin((2 * Math.PI * 6 * (i - on)) / RATE) : 0;
      const hum = k === 0 ? 400 * Math.sin((2 * Math.PI * 50 * i) / 200) : 0;
      return Math.round(1000 + 50 * rnd() + ev + hum);
    });
    e.loadWaveform(`seis|ST0${k + 1}`, encodeWaveform([{ startMs: T0, sampleRate: RATE, samples: x }]));
  });
  return e;
}

describe("workbench signal ops", () => {
  it("draws the STA/LTA over the range, fed from the lead, with the trigger at the event", async () => {
    const e = engine();
    const tuning = { band: [1, 15] as [number, number], staS: 1, ltaS: 30, triggerOn: 3.5, triggerOff: 1.5 };
    const r = (await e.handle({ op: "wbStaLta", request: { key: "seis|ST01", t0: T0 + 60_000, t1: T0 + 120_000, lead: T0, tuning, width: 200 } })) as WorkbenchStaLta;
    expect(r.status).toBe("ok");
    expect(r.max.length).toBe(200);
    expect(r.readyAt).toBeLessThan(T0 + 60_000);
    expect(r.triggers.length).toBeGreaterThan(0);
    expect(Math.abs(r.triggers[0]!.on - (T0 + 90_000))).toBeLessThan(1000);
    expect(r.peak).toBeGreaterThan(3.5);
    const none = (await e.handle({ op: "wbStaLta", request: { key: "seis|NONE", t0: T0, t1: T0 + 1000, lead: T0, tuning, width: 10 } })) as WorkbenchStaLta;
    expect(none.status).toBe("no-data");
  });

  it("notches the hum and resamples a trace range", async () => {
    const e = engine();
    const base = { key: "seis|ST01", sid: "ST01", t0: T0, t1: T0 + 60_000, correction: null };
    const plain = (await e.handle({ op: "wbTrace", range: base, width: 100 })) as WorkbenchTrace;
    const notched = (await e.handle({ op: "wbTrace", range: { ...base, process: { notch: { f: 25, q: 30, harmonics: 1 } } }, width: 100 })) as WorkbenchTrace;
    expect(notched.peak).toBeLessThan(plain.peak / 2);
    const res = (await e.handle({ op: "wbTrace", range: { ...base, process: { resampleHz: 40 } }, width: 100 })) as WorkbenchTrace;
    expect(res.rate).toBe(40);
  });

  it("stacks channels aligned by correlation, recovering the stations' offsets", async () => {
    const e = engine();
    const items = ["seis|ST01", "seis|ST02", "seis|ST03"].map((key) => ({ key, anchor: T0 + 90_000 }));
    const r = (await e.handle({ op: "wbStack", request: { items, options: { pre: 1000, post: 3000, align: "cc", maxLagMs: 300, method: "pws" }, band: [2, 15] } })) as WorkbenchStack;
    expect(r.status).toBe("ok");
    expect(r.used).toBe(3);
    const rel = r.shiftsMs.map((v) => v - r.shiftsMs[0]!);
    expect(Math.abs(rel[1]! - 120)).toBeLessThan(15);
    expect(Math.abs(rel[2]! + 80)).toBeLessThan(15);
    expect(r.stack.length).toBe(401);
  });
});
