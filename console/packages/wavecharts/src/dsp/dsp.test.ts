import { describe, expect, it } from "vitest";
import { cfft, irfft, rfft } from "./fft";
import { NoResponseError, removeResponse, responseCurve } from "./deconvolve";
import { evaluateResponse, responseKind, woodAndersonAt, type ChannelResponse, type ResponseStage } from "./response";
import { amplitudeSpectrum, centroidFrequency, frequencyIndex, peakFrequency, welch } from "./spectrum";
import { direction, polarization, toZne } from "./polarization";

/** A deterministic normal generator (mulberry32 + Box-Muller), so the statistics checks never flake. */
function gauss(seed: number): () => number {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
}

const BROADBAND: ChannelResponse = {
  sid: "FDSN:XX_ST01_00_H_H_Z",
  network: "XX",
  station: "ST01",
  location: "00",
  channel: "HHZ",
  sample_rate: 100,
  azimuth_deg: 0,
  dip_deg: -90,
  latitude: -7.5,
  longitude: 100.4,
  elevation_m: 1500,
  sensitivity: null,
  response: {
    input_units: "M/S",
    sensitivity: 8e8,
    frequency: 1,
    stages: [
      {
        kind: "paz",
        input_units: "M/S",
        output_units: "V",
        gain: 754.3,
        gain_frequency: 1,
        transfer: "LAPLACE (RADIANS/SECOND)",
        normalization_factor: 98656.828,
        normalization_frequency: 1,
        zeros: [[0, 0], [0, 0]],
        poles: [[-0.037, 0.037], [-0.037, -0.037], [-222.1, 222.1], [-222.1, -222.1]],
      },
      { kind: "gain", input_units: "V", output_units: "COUNTS", gain: 8e8 / 754.3, gain_frequency: 1 },
    ],
  },
};

function maxAbsErr(a: ArrayLike<number>, b: ArrayLike<number>, from: number, to: number): number {
  let e = 0;
  for (let i = from; i < to; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!));
  return e;
}

describe("fft", () => {
  it("matches a direct DFT and inverts", () => {
    const g = gauss(1);
    const x = Array.from({ length: 64 }, g);
    const { re, im } = rfft(x, 64);
    for (const k of [0, 1, 7, 31, 32]) {
      let r = 0;
      let i = 0;
      for (let n = 0; n < 64; n++) {
        r += x[n]! * Math.cos((-2 * Math.PI * k * n) / 64);
        i += x[n]! * Math.sin((-2 * Math.PI * k * n) / 64);
      }
      expect(re[k]).toBeCloseTo(r, 9);
      expect(im[k]).toBeCloseTo(i, 9);
    }
    const back = irfft(re, im, 64);
    expect(maxAbsErr(back, x, 0, 64)).toBeLessThan(1e-12);
    const cr = Float64Array.from(x);
    const ci = new Float64Array(64);
    cfft(cr, ci);
    cfft(cr, ci, true);
    expect(cr[5]! / 64).toBeCloseTo(x[5]!, 12);
  });
});

describe("instrument response", () => {
  it("evaluates to the sensitivity at the normalisation frequency", () => {
    const h = evaluateResponse(BROADBAND, [1]);
    expect(Math.hypot(h.re[0]!, h.im[0]!) / 8e8).toBeCloseTo(1, 4);
    const curve = responseCurve(BROADBAND, 0.001, 50);
    expect(curve.amp[0]!).toBeLessThan(curve.amp[100]!);
  });

  it("evaluates numerator-only coefficients like the same FIR, and an IIR as N/D", () => {
    const decimation = { input_sample_rate: 100, factor: 1, offset: 0, delay: 0, correction: 0 };
    const taps = [0.25, 0.5, 0.25];
    const fir = { kind: "fir" as const, input_units: "COUNTS", output_units: "COUNTS", gain: 1, gain_frequency: 1, symmetry: "NONE", coefficients: taps, decimation };
    const cf = { kind: "coefficients" as const, input_units: "COUNTS", output_units: "COUNTS", gain: 1, gain_frequency: 1, transfer: "DIGITAL", numerators: taps, decimation };
    const withStage = (st: ResponseStage): ChannelResponse => ({ ...BROADBAND, response: { ...BROADBAND.response!, stages: [...BROADBAND.response!.stages, st] } });
    const freqs = [0.5, 5, 20];
    const a = evaluateResponse(withStage(fir), freqs);
    const b = evaluateResponse(withStage(cf), freqs);
    for (let i = 0; i < freqs.length; i++) {
      expect(b.re[i]!).toBeCloseTo(a.re[i]!, 3);
      expect(b.im[i]!).toBeCloseTo(a.im[i]!, 3);
    }
    const iir = { ...cf, numerators: [0.995, -0.995], denominators: [1, -0.99], gain_frequency: 10 };
    const plain = evaluateResponse(BROADBAND, [10, 0.01]);
    const h = evaluateResponse(withStage(iir), [10, 0.01]);
    expect(Math.hypot(h.re[0]!, h.im[0]!) / Math.hypot(plain.re[0]!, plain.im[0]!)).toBeCloseTo(1, 6);
    expect(Math.hypot(h.re[1]!, h.im[1]!) / Math.hypot(plain.re[1]!, plain.im[1]!)).toBeLessThan(0.2);
  });

  it("classifies what can be removed", () => {
    expect(responseKind(BROADBAND)).toBe("full");
    expect(responseKind({ ...BROADBAND, response: null, sensitivity: { value: 8e8, frequency: 1, input_units: "M/S" } })).toBe("sensitivity");
    expect(responseKind({ ...BROADBAND, response: null, sensitivity: null })).toBe("none");
    expect(() => removeResponse([1, 2, 3], 100, { ...BROADBAND, response: null }, { output: "velocity", preFilter: null, waterLevel: 60 })).toThrow(NoResponseError);
  });

  // A sine through the response, in counts, round-trips to the ground motion that made it.
  const rate = 100;
  const n = 6000;
  const f0 = 2;
  const amp = 1e-6;
  const h = evaluateResponse(BROADBAND, [f0]);
  const gain = Math.hypot(h.re[0]!, h.im[0]!);
  const phase = Math.atan2(h.im[0]!, h.re[0]!);
  const counts = Float64Array.from({ length: n }, (_, i) => gain * amp * Math.sin(2 * Math.PI * f0 * (i / rate) + phase));
  const opts = { preFilter: [0.05, 0.1, 40, 45] as [number, number, number, number], waterLevel: 60 };
  const inner = [n * 0.15, n * 0.85] as const;

  it("removes a poles-and-zeros response to velocity", () => {
    const v = removeResponse(counts, rate, BROADBAND, { output: "velocity", ...opts });
    const want = Float64Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * f0 * (i / rate)));
    expect(maxAbsErr(v, want, ...inner) / amp).toBeLessThan(0.01);
  });

  it("integrates to displacement and differentiates to acceleration", () => {
    const d = removeResponse(counts, rate, BROADBAND, { output: "displacement", ...opts });
    const w = 2 * Math.PI * f0;
    const wantD = Float64Array.from({ length: n }, (_, i) => (-amp / w) * Math.cos(w * (i / rate)));
    expect(maxAbsErr(d, wantD, ...inner) / (amp / w)).toBeLessThan(0.01);
    const a = removeResponse(counts, rate, BROADBAND, { output: "acceleration", ...opts });
    const wantA = Float64Array.from({ length: n }, (_, i) => amp * w * Math.cos(w * (i / rate)));
    expect(maxAbsErr(a, wantA, ...inner) / (amp * w)).toBeLessThan(0.01);
  });

  it("simulates a Wood-Anderson seismograph in mm", () => {
    const wa = removeResponse(counts, rate, BROADBAND, { output: "wood-anderson", ...opts });
    const [wr, wi] = woodAndersonAt(f0);
    const peak = (amp / (2 * Math.PI * f0)) * Math.hypot(wr, wi) * 1000;
    let max = 0;
    for (let i = inner[0]; i < inner[1]; i++) max = Math.max(max, Math.abs(wa[i]!));
    expect(max / peak).toBeCloseTo(1, 2);
    expect(Math.hypot(...woodAndersonAt(30))).toBeCloseTo(2080, -1);
  });

  it("divides by the sensitivity alone when that is all there is", () => {
    const flat: ChannelResponse = { ...BROADBAND, response: null, sensitivity: { value: 2e9, frequency: 1, input_units: "NM/S" } };
    const x = Float64Array.from({ length: 4000 }, (_, i) => 2e9 * 1e3 * Math.sin(2 * Math.PI * 5 * (i / rate)));
    const v = removeResponse(x, rate, flat, { output: "velocity", preFilter: null, waterLevel: null });
    expect(v[2005]! / 1e-6).toBeCloseTo(1, 3);
  });
});

describe("spectra", () => {
  it("reads a sinusoid's amplitude at its frequency, with peak, centroid and FI", () => {
    const rate = 100;
    const x = Float64Array.from({ length: 4096 }, (_, i) => 3 * Math.sin(2 * Math.PI * 12.5 * (i / rate)) + 1 * Math.sin(2 * Math.PI * 1.5 * (i / rate)));
    const s = amplitudeSpectrum(x, rate);
    const p = peakFrequency(s.f, s.amp)!;
    expect(p.f).toBeCloseTo(12.5, 1);
    expect(p.value).toBeCloseTo(3, 1);
    const c = centroidFrequency(s.f, s.amp)!;
    expect(c).toBeGreaterThan(1.5);
    expect(c).toBeLessThan(12.5);
    const bands = { lower: [1, 2], upper: [10, 20] } as { lower: [number, number]; upper: [number, number] };
    const low = amplitudeSpectrum(x.map((_, i) => 1 * Math.sin(2 * Math.PI * 12.5 * (i / rate)) + 3 * Math.sin(2 * Math.PI * 1.5 * (i / rate))), rate);
    expect(frequencyIndex(s, bands)! - frequencyIndex(low, bands)!).toBeCloseTo(Math.log10(9), 1);
    expect(frequencyIndex(s, { lower: [1, 2], upper: [40, 60] })).toBeNull();
  });

  it("gives white noise a flat Welch PSD at 2σ²/rate", () => {
    const g = gauss(7);
    const rate = 100;
    const sigma = 2;
    const x = Float64Array.from({ length: 200_000 }, () => sigma * g());
    const { f, psd, segments } = welch(x, rate, 1024);
    expect(segments).toBeGreaterThan(300);
    const level = (2 * sigma * sigma) / rate;
    const mean = (a: number, b: number) => {
      let s = 0;
      let k = 0;
      for (let i = 0; i < f.length; i++)
        if (f[i]! > a && f[i]! < b) {
          s += psd[i]!;
          k++;
        }
      return s / k;
    };
    expect(mean(0.5, 49) / level).toBeCloseTo(1, 1);
    expect(mean(1, 10) / mean(30, 45)).toBeCloseTo(1, 1);
  });
});

describe("polarisation", () => {
  const rate = 100;
  const n = 400;
  const g = gauss(3);
  const wavelet = Float64Array.from({ length: n }, (_, i) => {
    const t = (i - 200) / rate;
    return Math.exp(-((t / 0.15) ** 2)) * Math.cos(2 * Math.PI * 4 * t);
  });
  // A P wave from back-azimuth 60°, 30° from vertical: upward motion points towards azimuth 240°.
  const baz = 60;
  const inc = 30;
  const r = Math.PI / 180;
  const u = [Math.cos(inc * r), Math.sin(inc * r) * Math.cos((baz + 180) * r), Math.sin(inc * r) * Math.sin((baz + 180) * r)];
  const z = wavelet.map((v) => u[0]! * v + 0.002 * g());
  const nn = wavelet.map((v) => u[1]! * v + 0.002 * g());
  const e = wavelet.map((v) => u[2]! * v + 0.002 * g());

  it("finds rectilinearity ≈ 1, the back-azimuth and the incidence of a linear synthetic", () => {
    const p = polarization(z, nn, e)!;
    expect(p.rectilinearity).toBeGreaterThan(0.99);
    expect(p.backAzimuth).toBeCloseTo(baz, 0);
    expect(p.incidence).toBeCloseTo(inc, 0);
  });

  it("rotates misaligned horizontals to N and E first", () => {
    const rot = 30 * r;
    const h1 = nn.map((v, i) => v * Math.cos(rot) + e[i]! * Math.sin(rot));
    const h2 = nn.map((v, i) => -v * Math.sin(rot) + e[i]! * Math.cos(rot));
    const zne = toZne([h1, z, h2], [{ azimuth: 30, dip: 0 }, { azimuth: 0, dip: -90 }, { azimuth: 120, dip: 0 }])!;
    const p = polarization(...zne)!;
    expect(p.backAzimuth).toBeCloseTo(baz, 0);
    expect(direction({ azimuth: 0, dip: -90 })[0]).toBeCloseTo(1, 12);
    expect(toZne([z, z, e], [{ azimuth: 0, dip: -90 }, { azimuth: 0, dip: -90 }, { azimuth: 90, dip: 0 }])).toBeNull();
  });

  it("gives circular motion a low rectilinearity", () => {
    const zc = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / 50));
    const nc = Float64Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / 50));
    const p = polarization(zc, nc, new Float64Array(n))!;
    expect(p.rectilinearity).toBeLessThan(0.55);
  });
});

describe("ObsPy cross-check", () => {
  it("removes the response as ObsPy's remove_response does (fixture generated offline)", async () => {
    const ref = (await import("../testdata/response-obspy.json")).default as unknown as {
      rate: number;
      pre_filt: [number, number, number, number];
      water_level: number;
      counts: number[];
      VEL: number[];
      DISP: number[];
      ACC: number[];
      WA: number[];
    };
    const n = ref.counts.length;
    for (const [key, output] of [["VEL", "velocity"], ["DISP", "displacement"], ["ACC", "acceleration"], ["WA", "wood-anderson"]] as const) {
      const got = removeResponse(ref.counts, ref.rate, BROADBAND, { output, preFilter: ref.pre_filt, waterLevel: ref.water_level });
      const want = ref[key];
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(want[i]!));
      expect(maxAbsErr(got, want, Math.floor(n * 0.1), Math.floor(n * 0.9)) / peak, key).toBeLessThan(0.005);
    }
  });
});
