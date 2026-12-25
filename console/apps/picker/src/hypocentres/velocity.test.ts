import { describe, expect, it } from "vitest";
import type { Volcano } from "../api";
import { profileBottom, profileSteps, stepLine, velocityModel, vsOf } from "./velocity";

const layers = [
  { top_km: 2, vp_km_s: 4.5, vp_vs: 1.75 },
  { top_km: -3, vp_km_s: 2.5, vp_vs: 1.8 },
  { top_km: 0, vp_km_s: 3.5, vp_vs: 1.75 },
];

describe("velocity profile", () => {
  it("derives Vs from Vp and Vp/Vs", () => {
    expect(vsOf(3.5, 1.75)).toBeCloseTo(2);
    expect(vsOf(3, 0)).toBe(0);
  });

  it("sorts the layers and runs each down to the next one's top", () => {
    const s = profileSteps(layers, 10);
    expect(s.map((x) => [x.top, x.bottom, x.vp])).toEqual([
      [-3, 0, 2.5],
      [0, 2, 3.5],
      [2, 10, 4.5],
    ]);
    expect(s[1]!.vs).toBeCloseTo(2);
  });

  it("draws a step line: down each layer, across at each interface", () => {
    expect(stepLine(profileSteps(layers, 10), "vp")).toEqual([
      [2.5, -3], [2.5, 0],
      [3.5, 0], [3.5, 2],
      [4.5, 2], [4.5, 10],
    ]);
  });

  it("ends at the search depth, else below the deepest layer", () => {
    expect(profileBottom(layers, 15)).toBe(15);
    expect(profileBottom(layers, 1)).toBe(5);
    expect(profileBottom([{ top_km: 0, vp_km_s: 3, vp_vs: 1.7 }, { top_km: 20, vp_km_s: 6, vp_vs: 1.7 }])).toBe(25);
  });

  it("reads the layered model, else the uniform half-space", () => {
    const base = { id: "v", display_name: "V", timezone: "UTC" };
    const layered = { ...base, location: { model: { name: "andesitic-generic", layers, calibrated: false } } } as Volcano;
    expect(velocityModel(layered)).toMatchObject({ name: "andesitic-generic", calibrated: false, uniform: false });
    const uniform = { ...base, location: { vp_km_s: 2.5, vp_vs: 1.73, summit: { elevation_m: 2930 } } } as Volcano;
    expect(velocityModel(uniform, "uniform")).toMatchObject({ name: "uniform", uniform: true, layers: [{ top_km: -2.93, vp_km_s: 2.5, vp_vs: 1.73 }] });
    expect(velocityModel({ ...base } as Volcano)).toBeNull();
  });
});
