import { describe, expect, it } from "vitest";
import ref from "../testdata/signal-ref.json";
import { iirnotch, notchFilter, notchFiltfilt, notchSos } from "./notch";
import { rateRatio, resamplePoly, resampleTo } from "./resample";
import { staLta, staLtaTuning } from "./stalta";
import { instantaneousPhase, stackTraces, stackWindows, windowAt } from "./stack";
import { sosGain } from "../filter";

// Reference outputs from SciPy and the detector service (testdata/signal_ref.py).
type Ref = {
  x: number[];
  notch: { f: number; q: number; fs: number; b: number[]; a: number[]; lfilter: number[]; filtfilt: number[] }[];
  resample: { up: number; down: number; padtype: "constant" | "mean"; y: number[] }[];
  stalta: { name: string; rate: number; tuning: number[]; max_on_s: number; x: number[]; ratio: number[] }[];
};
const R = ref as Ref;

function maxRelErr(a: ArrayLike<number>, b: number[]): number {
  const scale = Math.max(...b.map(Math.abs)) || 1;
  let e = 0;
  for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!) / scale);
  return e;
}

describe("notch against SciPy iirnotch", () => {
  for (const c of R.notch) {
    it(`${c.f} Hz Q ${c.q} at ${c.fs} Hz: coefficients, lfilter and filtfilt`, () => {
      const { b, a } = iirnotch(c.f, c.q, c.fs);
      b.forEach((v, i) => expect(v).toBeCloseTo(c.b[i]!, 12));
      a.forEach((v, i) => expect(v).toBeCloseTo(c.a[i]!, 12));
      expect(maxRelErr(notchFilter(R.x, c.f, c.fs, c.q), c.lfilter)).toBeLessThan(1e-9);
      expect(maxRelErr(notchFiltfilt(R.x, c.f, c.fs, c.q), c.filtfilt)).toBeLessThan(1e-9);
    });
  }

  it("removes the mains line and its harmonics, and passes the rest", () => {
    const sos = notchSos(50, 500, 30, 3);
    expect(sos.length).toBe(18);
    for (const f of [50, 100, 150]) expect(sosGain(sos, f, 500)).toBeLessThan(1e-6);
    expect(sosGain(sos, 10, 500)).toBeGreaterThan(0.99);
    expect(notchSos(50, 120, 30, 3).length).toBe(6);
    expect(() => iirnotch(60, 30, 100)).toThrow(RangeError);
  });
});

describe("resampling against SciPy resample_poly", () => {
  for (const c of R.resample) {
    it(`up ${c.up} down ${c.down} (${c.padtype})`, () => {
      const y = resamplePoly(R.x.slice(0, 200), c.up, c.down, c.padtype);
      expect(y.length).toBe(c.y.length);
      expect(maxRelErr(y, c.y)).toBeLessThan(1e-9);
    });
  }

  it("finds the rational factors of a rate change", () => {
    expect(rateRatio(100, 40)).toEqual({ up: 2, down: 5 });
    expect(rateRatio(200, 50)).toEqual({ up: 1, down: 4 });
    expect(resampleTo(R.x, 100, 100).length).toBe(R.x.length);
    expect(resampleTo(R.x, 100, 25).length).toBe(R.x.length / 4);
  });
});

describe("STA/LTA against the detector service", () => {
  for (const c of R.stalta) {
    it(`${c.name}: the ratio sample by sample, and its triggers`, () => {
      const [lo, hi, sta, lta, on, off] = c.tuning as [number, number, number, number, number, number];
      const tuning = staLtaTuning({ band_hz: [lo, hi], sta_s: sta, lta_s: lta, trigger_on: on, trigger_off: off });
      const r = staLta(c.x, c.rate, tuning, c.max_on_s);
      expect(maxRelErr(r.ratio, c.ratio)).toBeLessThan(1e-7);
      // Triggers as the detector's state machine sees the reference ratio.
      const want: { on: number; off: number | null }[] = [];
      let onFor = -1;
      c.ratio.forEach((v, i) => {
        if (i < lta * c.rate) return;
        if (onFor < 0) {
          if (v > on) {
            onFor = 0;
            want.push({ on: i, off: null });
          }
        } else if (++onFor > c.max_on_s * c.rate || v < off) {
          onFor = -1;
          want[want.length - 1]!.off = i;
        }
      });
      expect(want.length).toBeGreaterThan(0);
      expect(r.triggers).toEqual(want);
    });
  }

  it("is zero while the LTA fills and takes defaults for missing settings", () => {
    const r = staLta(R.stalta[0]!.x, 20, staLtaTuning({ band_hz: [1, 8], sta_s: 0.5, lta_s: 5 }));
    expect(Array.from(r.ratio.subarray(0, 99)).every((v) => v === 0)).toBe(true);
    expect(staLtaTuning(null)).toEqual({ band: [1, 15], staS: 1, ltaS: 30, triggerOn: 3.5, triggerOff: 1.5 });
  });
});

describe("stacking", () => {
  const rate = 100;
  const wavelet = (t: number) => Math.exp(-((t / 0.08) ** 2)) * Math.sin(2 * Math.PI * 8 * t);
  const noise = (seed: number) => {
    let s = seed;
    return () => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s / 2147483648 - 0.5;
    };
  };
  // Ten traces with the wavelet at known times, 4 s long, starting at 0 ms.
  const onsets = [1500, 1530, 1480, 1510, 1550, 1460, 1520, 1490, 1505, 1475];
  const traces = onsets.map((on, k) => {
    const r = noise(k + 1);
    return { y: Array.from({ length: 400 }, (_, i) => wavelet(i / rate - on / 1000) + 0.6 * r()), start: 0, rate };
  });

  it("interpolates windows and refuses uncovered ones", () => {
    const w = windowAt({ y: [0, 10, 20, 30], start: 1000, rate: 100 }, 1005, 3, 100)!;
    expect(Array.from(w)).toEqual([5, 15, 25]);
    expect(windowAt({ y: [0, 1], start: 0, rate: 100 }, 5, 3, 100)).toBeNull();
  });

  it("aligns on cross-correlation lags and recovers the known shifts", () => {
    const anchors = onsets.map(() => 1500);
    const r = stackTraces(traces, anchors, { pre: 200, post: 300, align: "cc", maxLagMs: 80 });
    const shifts = r.shiftsMs.map((s, i) => s - (onsets[i]! - 1500));
    const mean = shifts.reduce((a, b) => a + b, 0) / shifts.length;
    for (const s of shifts) expect(Math.abs(s - mean)).toBeLessThan(6);
    expect(r.used).toBe(10);
  });

  it("phase weighting suppresses incoherent noise against the linear stack", () => {
    const r = stackTraces(traces, onsets, { pre: 1000, post: 1000, method: "pws", power: 2 });
    const at = (x: Float64Array, ms: number) => x[Math.round(((ms + 1000) * rate) / 1000)]!;
    const offPeak = (x: Float64Array) => Math.max(...Array.from(x.subarray(0, 60)).map(Math.abs));
    const peak = (x: Float64Array) => Math.max(...[-30, -20, -10, 0, 10, 20, 30].map((ms) => Math.abs(at(x, ms))));
    expect(peak(r.stack) / offPeak(r.stack)).toBeGreaterThan(3 * (peak(r.linear) / offPeak(r.linear)));
    expect(Math.max(...Array.from(r.coherence))).toBeLessThanOrEqual(1 + 1e-12);
  });

  it("stacks identical windows to themselves, with full coherence", () => {
    const w = Array.from({ length: 64 }, (_, i) => Math.sin(i / 3));
    const s = stackWindows([w, w, w], "pws");
    for (let i = 5; i < 59; i++) expect(s.coherence[i]).toBeCloseTo(1, 9);
    expect(s.linear[10]).toBeCloseTo(w[10]!, 12);
  });

  it("finds the instantaneous phase of a cosine", () => {
    const n = 256;
    const x = Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 16 * i) / n));
    const ph = instantaneousPhase(x);
    expect(Math.abs(ph[0]!)).toBeLessThan(1e-9);
    expect(ph[4]).toBeCloseTo(Math.PI / 2, 9);
  });
});
