import { describe, expect, it } from "vitest";
import type { PhasePick } from "@openkaldera/wavecharts";
import { eventSchema, locationModels, volcanoSchema } from "../../api";
import { automaticOrigin, ellipseExtent, layersOf, picksDirty, residualsOf, stepWeight, trialRequest, trialRows } from "./locate";

const T0 = Date.parse("2026-12-05T10:00:00Z");
const pick = (sid: string, phase: PhasePick["phase"], dt: number, id = `${sid}${phase}`): PhasePick => ({ id, trackId: sid, sid, phase, time: T0 + dt });
const SA = "FDSN:XX_STA_00_HH_Z";
const SB = "FDSN:XX_STB_00_HH_Z";

const origin = (method: string, mode: string, extra: Record<string, unknown> = {}) => ({
  id: method, time: new Date(T0).toISOString(), latitude: -7.54, longitude: 100.44, depth_km: 2, method, evaluation_mode: mode, created_at: new Date(T0).toISOString(), ...extra,
});
const event = (extra: Record<string, unknown> = {}) =>
  eventSchema.parse({
    id: "e1", volcano: "volcano1", time: new Date(T0).toISOString(), duration_s: 20, type: "VTA", evaluation_mode: "manual", evaluation_status: "preliminary",
    created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(), version: 3,
    picks: [{ sid: SA, phase: "P", time: new Date(T0 + 1000).toISOString(), uncertainty_s: 0.05 }, { sid: SB, phase: "S", time: new Date(T0 + 2500).toISOString() }],
    ...extra,
  });

const volcano = volcanoSchema.parse({
  id: "volcano1", display_name: "Volcano 1", timezone: "UTC",
  location: {
    vp_km_s: 3, vp_vs: 1.8,
    model: { name: "generic", layers: [{ top_km: -3, vp_km_s: 2.5, vp_vs: 1.75 }, { top_km: 2, vp_km_s: 4 }] },
    models: [{ name: "faster", layers: [{ top_km: -3, vp_km_s: 3.5 }] }, { name: "generic", layers: [{ top_km: -3, vp_km_s: 9 }] }],
  },
});

describe("trial picks", () => {
  it("keeps P and S once per stream, earliest first, with the saved uncertainty", () => {
    const rows = trialRows([pick(SB, "S", 2500), pick(SA, "P", 1000), pick(SA, "P", 1200, "dup"), pick(SA, "Coda" as PhasePick["phase"], 9000)], event());
    expect(rows.map((r) => r.key)).toEqual([`${SA}|P`, `${SB}|S`]);
    expect(rows[0]!.station).toBe("XX.STA");
    expect(rows[0]!.uncertainty).toBe(0.05);
    expect(rows[1]!.uncertainty).toBeNull();
  });

  it("knows when the seismogram's picks are not the saved ones", () => {
    const ps = [pick(SA, "P", 1000), pick(SB, "S", 2500)];
    expect(picksDirty(ps, event())).toBe(false);
    expect(picksDirty([pick(SA, "P", 1100), pick(SB, "S", 2500)], event())).toBe(true);
    expect(picksDirty(ps.slice(0, 1), event())).toBe(true);
    expect(picksDirty(ps, null)).toBe(true);
  });

  it("steps weights along the ladder and stops at its ends", () => {
    expect(stepWeight(1, 1)).toBe(2);
    expect(stepWeight(1, -1)).toBe(0.5);
    expect(stepWeight(0, -1)).toBe(0);
    expect(stepWeight(4, 1)).toBe(4);
    expect(stepWeight(0.7, 1)).toBe(1);
  });

  it("sends each pick with its weight, the model and the depth", () => {
    const rows = trialRows([pick(SA, "P", 1000), pick(SB, "S", 2500)], event());
    const req = trialRequest(rows, { [`${SB}|S`]: 0 }, "faster", 1.5);
    expect(req).toEqual({
      model: "faster",
      depth_km: 1.5,
      picks: [
        { sid: SA, phase: "P", time: "2026-12-05T10:00:01.000Z", uncertainty_s: 0.05, weight: 1 },
        { sid: SB, phase: "S", time: "2026-12-05T10:00:02.500Z", uncertainty_s: null, weight: 0 },
      ],
    });
  });
});

describe("solutions", () => {
  it("takes the automatic solution from the locator, never the analyst's or a relocation", () => {
    const ev = event({ origins: [origin("manual-nonlinloc-generic-v1", "manual"), origin("growclust-generic-v1", "automatic"), origin("nonlinloc-generic-v1", "automatic")] });
    expect(automaticOrigin(ev, [])?.method).toBe("nonlinloc-generic-v1");
    expect(automaticOrigin(null, [])).toBeNull();
  });

  it("reads residuals and whether each arrival was used", () => {
    const m = residualsOf({ arrivals: [{ sid: SA, phase: "P", residual_s: 0.02, weight: 1 }, { sid: SB, phase: "S", residual_s: -0.4, weight: 0 }, { sid: SB, phase: "P", residual_s: null, weight: 1 }] });
    expect(m.get(`${SA}|P`)).toEqual({ residual: 0.02, used: true });
    expect(m.get(`${SB}|S`)).toEqual({ residual: -0.4, used: false });
    expect(m.has(`${SB}|P`)).toBe(false);
  });

  it("projects an ellipse onto east and north", () => {
    const ns = ellipseExtent(2, 1, 0);
    expect(ns.north).toBeCloseTo(2);
    expect(ns.east).toBeCloseTo(1);
    const ew = ellipseExtent(2, 1, 90);
    expect(ew.east).toBeCloseTo(2);
    expect(ew.north).toBeCloseTo(1);
  });
});

describe("models", () => {
  it("offers the volcano's model, the alternatives (once each) and the half-space", () => {
    expect(locationModels(volcano)).toEqual([
      { name: "generic", layered: true },
      { name: "faster", layered: true },
      { name: "homogeneous", layered: false },
    ]);
  });

  it("gives P and S layers of the chosen model, and the half-space's", () => {
    expect(layersOf(volcano, "generic", "P").map((l) => l.vp_km_s)).toEqual([2.5, 4]);
    expect(layersOf(volcano, "generic", "S")[0]!.vp_km_s).toBeCloseTo(2.5 / 1.75);
    expect(layersOf(volcano, "faster", "P")[0]!.vp_km_s).toBe(3.5);
    expect(layersOf(volcano, "homogeneous", "S")[0]!.vp_km_s).toBeCloseTo(3 / 1.8);
    expect(layersOf(volcano, "unknown", "P").map((l) => l.vp_km_s)).toEqual([2.5, 4]);
    expect(layersOf(null, null, "P")).toEqual([]);
  });
});
