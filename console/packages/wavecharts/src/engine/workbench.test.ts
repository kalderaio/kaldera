import { describe, expect, it } from "vitest";
import { WaveClient } from "../client";
import type { ChannelResponse } from "../dsp/response";
import { encodeWaveform } from "../format";
import { WaveEngine } from "./WaveEngine";

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const RATE = 100;

const channel = (sid: string, azimuth: number, dip: number, stages = true): ChannelResponse => ({
  sid,
  network: "XX",
  station: "ST01",
  location: "00",
  channel: sid.slice(-5).replace(/_/g, ""),
  sample_rate: RATE,
  azimuth_deg: azimuth,
  dip_deg: dip,
  latitude: -7.5,
  longitude: 100.4,
  elevation_m: 1200,
  sensitivity: stages ? null : { value: 1e9, frequency: 1, input_units: "M/S" },
  response: stages
    ? { input_units: "M/S", sensitivity: 1e9, frequency: 1, stages: [{ kind: "paz", input_units: "M/S", output_units: "V", gain: 1000, gain_frequency: 1, transfer: "LAPLACE (RADIANS/SECOND)", normalization_factor: 1, normalization_frequency: 1, zeros: [], poles: [] }, { kind: "gain", input_units: "V", output_units: "COUNTS", gain: 1e6, gain_frequency: 1 }] }
    : null,
});

const Z = "FDSN:XX_ST01_00_H_H_Z";
const N = "FDSN:XX_ST01_00_H_H_N";
const E = "FDSN:XX_ST01_00_H_H_E";

/** A minute of 5 Hz motion (1 µm/s on Z) with a P-like pulse at 30 s from back-azimuth 135°. */
function engine(): WaveEngine {
  const e = new WaveEngine();
  const n = 60 * RATE;
  const baz = 135 * (Math.PI / 180);
  const away = baz + Math.PI;
  const inc = 25 * (Math.PI / 180);
  const pulse = (i: number) => Math.exp(-(((i - 30 * RATE) / (0.3 * RATE)) ** 2)) * Math.sin((2 * Math.PI * 5 * i) / RATE);
  const comp = (w: number) => Int32Array.from({ length: n }, (_, i) => Math.round(1e9 * 1e-6 * w * pulse(i) + 1e9 * 1e-8 * Math.sin(i * 1.7)));
  e.loadWaveform(`seis|${Z}`, encodeWaveform([{ startMs: T0, sampleRate: RATE, samples: comp(Math.cos(inc)) }]));
  e.loadWaveform(`seis|${N}`, encodeWaveform([{ startMs: T0, sampleRate: RATE, samples: comp(Math.sin(inc) * Math.cos(away)) }]));
  e.loadWaveform(`seis|${E}`, encodeWaveform([{ startMs: T0, sampleRate: RATE, samples: comp(Math.sin(inc) * Math.sin(away)) }]));
  e.wb.responses.set(Z, channel(Z, 0, -90));
  e.wb.responses.set(N, channel(N, 0, 0));
  e.wb.responses.set(E, channel(E, 90, 0));
  return e;
}

const vel = { output: "velocity" as const, preFilter: [0.1, 0.2, 40, 45] as [number, number, number, number], waterLevel: 60 };
const range = (sid: string, correction: typeof vel | null = vel) => ({ key: `seis|${sid}`, sid, t0: T0, t1: T0 + 60_000, correction });

describe("workbench engine ops", () => {
  it("removes the response over a range and returns columns in m/s", () => {
    const e = engine();
    const tr = e.handle({ op: "wbTrace", range: range(Z), width: 300 });
    return tr.then((r) => {
      const t = r as Awaited<ReturnType<WaveClient["workbenchTrace"]>>;
      expect(t.status).toBe("ok");
      expect(t.unit).toBe("m/s");
      expect(t.response).toBe("full");
      expect(t.min.length).toBe(300);
      expect(t.peak).toBeGreaterThan(0.8e-6);
      expect(t.peak).toBeLessThan(1.2e-6);
      expect(Math.abs(t.peakMs - (T0 + 30_000))).toBeLessThan(300);
    });
  });

  it("says when a channel has no response instead of guessing", async () => {
    const e = engine();
    e.wb.responses.set(Z, { ...channel(Z, 0, -90), response: null, sensitivity: null });
    const t = (await e.handle({ op: "wbTrace", range: range(Z), width: 100 })) as { status: string };
    expect(t.status).toBe("no-response");
    const counts = (await e.handle({ op: "wbTrace", range: range(Z, null), width: 100 })) as { status: string; unit: string };
    expect(counts).toMatchObject({ status: "ok", unit: "counts" });
  });

  it("finds the spectral peak of the signal window, its FI and the SNR against a noise window", async () => {
    const e = engine();
    const s = (await e.handle({ op: "wbSpectrum", range: range(Z), signal: [T0 + 28_000, T0 + 32_000], noise: [T0 + 5_000, T0 + 15_000], fi: { lower: [1, 2], upper: [4, 8] } })) as Awaited<ReturnType<WaveClient["workbenchSpectrum"]>>;
    expect(s.status).toBe("ok");
    expect(s.peak!.f).toBeGreaterThan(4.5);
    expect(s.peak!.f).toBeLessThan(5.5);
    expect(s.fi!).toBeGreaterThan(0.5);
    expect(s.snrDb!).toBeGreaterThan(20);
    expect(s.signal!.f.length).toBeGreaterThan(50);
    expect(s.noise!.psd.length).toBeGreaterThan(10);
  });

  it("gives the back-azimuth and incidence of the pulse from three components", async () => {
    const e = engine();
    const p = (await e.handle({ op: "wbParticle", ranges: [range(Z), range(N), range(E)], window: [T0 + 29_000, T0 + 31_000] })) as Awaited<ReturnType<WaveClient["workbenchParticle"]>>;
    expect(p.status).toBe("ok");
    expect(p.polarization!.rectilinearity).toBeGreaterThan(0.95);
    expect(p.polarization!.backAzimuth).toBeCloseTo(135, 0);
    expect(p.polarization!.incidence).toBeCloseTo(25, 0);
    expect(p.assumedOrientation).toBe(false);
    expect(p.z.length).toBeLessThanOrEqual(1200);
  });

  it("computes the FI of event windows from counts", async () => {
    const e = engine();
    const fi = (await e.handle({ op: "wbFi", windows: [{ key: `seis|${Z}`, t0: T0 + 28_000, t1: T0 + 32_000 }, { key: "seis|missing", t0: T0, t1: T0 + 1000 }], fi: { lower: [1, 2], upper: [4, 8] } })) as (number | null)[];
    expect(fi[0]).toBeGreaterThan(0.5);
    expect(fi[1]).toBeNull();
  });

  it("fetches a channel's response through the client", async () => {
    const body = channel(Z, 0, -90);
    const c = new WaveClient({ token: () => "tok", inline: true });
    const engineOf = (c as unknown as { engine: WaveEngine }).engine;
    Object.defineProperty(engineOf, "fetchImpl", { value: async (url: string) => new Response(url.includes("ST02") ? null : JSON.stringify(body), { status: url.includes("ST02") ? 204 : 200 }) });
    expect(c.responseUrl(Z, T0)).toContain("/api/fdsnws/v1/response?sid=FDSN%3AXX_ST01_00_H_H_Z&time=2026-12-01");
    expect((await c.response(Z))?.station).toBe("ST01");
    expect(await c.response("FDSN:XX_ST02_00_H_H_Z")).toBeNull();
  });
});
