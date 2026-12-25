import { describe, expect, it } from "vitest";
import { statisticsSchema } from "../api";
import { bSummary } from "./SizeStatistics";
import { cumulativeLines, fmdData, grLine, logCeil, logTicks, magnitudeTicks, magnitudeTypes } from "./statsData";

const t = (k: string, v: Record<string, string | number>) => `${k} ${JSON.stringify(v)}`;

describe("grLine", () => {
  it("follows log10 N = a − b·M every 0.1", () => {
    const l = grLine(4, 1, 1, 1.3);
    expect(l.map((p) => p.m)).toEqual([1, 1.1, 1.2, 1.3]);
    expect(l[0]!.n).toBeCloseTo(1000);
    expect(l[3]!.n).toBeCloseTo(10 ** 2.7);
  });
  it("is empty without a or b", () => {
    expect(grLine(null, 1, 0, 2)).toEqual([]);
    expect(grLine(3, null, 0, 2)).toEqual([]);
  });
});

describe("log axis", () => {
  it("rounds up to a power of ten, at least 10", () => {
    expect(logCeil(0)).toBe(10);
    expect(logCeil(412)).toBe(1000);
    expect(logCeil(1000)).toBe(1000);
    expect(logTicks(1000)).toEqual([1, 10, 100, 1000]);
  });
  it("ticks magnitudes every 0.5 on narrow ranges", () => {
    expect(magnitudeTicks(0.3, 2.1)).toEqual([0.5, 1, 1.5, 2]);
    expect(magnitudeTicks(0, 4.2)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("fmdData", () => {
  const s = { fmd: { bins: [0.8, 0.9, 1.0, 1.1, 1.2], counts: [3, 10, 40, 20, 2], cumulative: [75, 72, 62, 22, 2] }, mc: 1.0, a: 3.2, b: 1.1 };
  it("pairs bins with counts and spans the range", () => {
    const d = fmdData(s);
    expect(d.bins[2]).toEqual({ m: 1, count: 40, cumulative: 62 });
    expect(d.xMin).toBe(0.8);
    expect(d.xMax).toBeCloseTo(1.3);
    expect(d.yMax).toBe(100);
  });
  it("draws the fit from Mc to the largest bin, never below one event", () => {
    const d = fmdData(s);
    expect(d.fit[0]!.m).toBe(1);
    expect(d.fit[d.fit.length - 1]!.m).toBe(1.2);
    expect(d.fit.every((p) => p.n >= 0.5)).toBe(true);
  });
  it("widens the axis to show an Mc beyond the bins", () => {
    const d = fmdData({ ...s, mc: 1.6, b: null });
    expect(d.xMax).toBe(1.7);
    expect(fmdData({ ...s, mc: 0.5 }).xMin).toBe(0.5);
  });
  it("has no fit without Mc or b", () => {
    expect(fmdData({ ...s, mc: null }).fit).toEqual([]);
    expect(fmdData({ ...s, b: null }).fit).toEqual([]);
  });
});

describe("statistics", () => {
  const raw = { volcano: "v", magnitude_type: "ML", count: 412, fmd: { bins: [], counts: [], cumulative: [] }, mc: 1.3, b: 1.02, b_uncertainty: 0.08, a: 4, n_above_mc: 412, reason: "", b_series: [] };
  it("parses without the energy block", () => {
    expect(statisticsSchema.parse(raw).energy).toEqual({ times: [], cumulative_j: {}, cumulative_benioff: {} });
  });
  it("summarises b with its uncertainty above Mc, or says why there is none", () => {
    expect(bSummary(statisticsSchema.parse(raw), t)).toBe('fmdSummary {"b":"1.02","u":"0.08","mc":"1.3","n":"412","type":"ML"}');
    expect(bSummary(statisticsSchema.parse({ ...raw, b: null, reason: "fewer than 50 events at or above Mc" }), t)).toBe('fmdNoB {"reason":"fewer than 50 events at or above Mc"}');
  });
});

describe("cumulativeLines", () => {
  it("keeps the vocabulary's order and drops flat types", () => {
    const info = (c: string) => ({ color: `#${c}`, name: c.toLowerCase() });
    const l = cumulativeLines({ B: [0, 1, 2], A: [1, 1, 3], Z: [0, 0, 0], X: [0, 2, 2] }, info, ["A", "B"]);
    expect(l.map((x) => x.key)).toEqual(["A", "B", "X"]);
    expect(l[0]).toMatchObject({ color: "#A", label: "a" });
  });
});

describe("magnitudeTypes", () => {
  it("offers the volcano's order and the one the service answered with", () => {
    expect(magnitudeTypes(["ML", "Md"], "ML")).toEqual(["ML", "Md"]);
    expect(magnitudeTypes([], "Mw")).toEqual(["Mw"]);
    expect(magnitudeTypes(undefined, undefined)).toEqual([]);
  });
});
