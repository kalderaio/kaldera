import { describe, expect, it } from "vitest";
import { importPlanSchema, matchingSchema } from "../api/catalogues";
import { actionCounts, centreOf, incomingKey, mapHalfWidth, matchingDrawing, niceCeil, pairedKeys, parseTolerance, planDrawing, scaleBarKm, timeExtent, toKm } from "./matchData";

const summit = { latitude: -7.54, longitude: 100.45 };
const pt = (id: string, time: string, lat: number | null, lon: number | null, magnitude: number | null = 2) => ({ id, time, type: "VTA", latitude: lat, longitude: lon, depth_km: 3, magnitude, magnitude_type: "ML" });

describe("the local projection", () => {
  it("puts the origin at zero and measures km east and north", () => {
    expect(toKm(summit, summit.latitude, summit.longitude)).toEqual({ x: 0, y: 0 });
    const north = toKm(summit, summit.latitude + 0.1, summit.longitude);
    expect(north.x).toBeCloseTo(0);
    expect(north.y).toBeCloseTo(11.06, 1);
    const east = toKm(summit, summit.latitude, summit.longitude + 0.1);
    expect(east.x).toBeCloseTo(11.03, 1);
    expect(east.y).toBeCloseTo(0);
  });

  it("finds the centre of located points, or none", () => {
    const d = matchingDrawing({ left: [pt("a", "2026-01-01T00:00:00Z", -7, 100), pt("b", "2026-01-01T00:00:00Z", -8, 101)], right: [pt("c", "2026-01-01T00:00:00Z", null, null)], pairs: [] });
    expect(centreOf([...d.left, ...d.right])).toEqual({ latitude: -7.5, longitude: 100.5 });
    expect(centreOf(d.right)).toBeNull();
  });
});

describe("map extent and scale bar", () => {
  it("rounds up to 1, 2, 2.5 or 5 × 10ⁿ", () => {
    expect(niceCeil(3)).toBe(5);
    expect(niceCeil(11)).toBe(20);
    expect(niceCeil(2.2)).toBe(2.5);
    expect(niceCeil(100)).toBe(100);
    expect(niceCeil(0)).toBe(1);
  });

  it("fits every located point, with a minimum", () => {
    const near = matchingDrawing({ left: [pt("a", "2026-01-01T00:00:00Z", -7.55, 100.45)], right: [], pairs: [] });
    expect(mapHalfWidth(summit, near.left)).toBe(5);
    const far = matchingDrawing({ left: [pt("a", "2026-01-01T00:00:00Z", -7.54, 100.8)], right: [pt("b", "2026-01-01T00:00:00Z", null, null)], pairs: [] });
    expect(mapHalfWidth(summit, [...far.left, ...far.right])).toBe(50);
  });

  it("gives a round bar of at most a fifth of the side", () => {
    expect(scaleBarKm(5)).toBe(2);
    expect(scaleBarKm(50)).toBe(20);
    expect(scaleBarKm(25)).toBe(10);
    expect(scaleBarKm(2.5)).toBe(1);
  });
});

describe("the plan drawing", () => {
  const plan = importPlanSchema.parse({
    catalogue: "regional", compare_with: "main", volcano: "volcano1", type: "VTA", uri: "a.xml", match: { time_s: 10, distance_km: 30, magnitude: 1 }, start: null, end: null,
    counts: { incoming: 3, new: 1, updated: 1, unchanged: 0, skipped: 1, matched: 1, local_only: 1 },
    events: [
      { ...pt("", "2026-11-01T00:00:00Z", -7.5, 100.4), public_id: "smi:a/1", agency: "A", action: "new", match: { left: "", right: "l1", dt_s: 1.2, distance_km: 3.4, dmag: 0.1 } },
      { ...pt("e2", "2026-11-01T01:00:00Z", -7.6, 100.5), public_id: "smi:a/2", agency: "A", action: "update", existing: "e2", match: null },
      { ...pt("", "0001-01-01T00:00:00Z", null, null, null), public_id: "", agency: "", action: "skip", reason: "no origin", match: null },
    ],
    local: [pt("l1", "2026-11-01T00:00:01Z", -7.51, 100.41), pt("l2", "2026-11-02T00:00:00Z", -7.52, 100.42)],
    applied: false,
  });

  it("draws incoming events but skipped ones, keyed by their place, and pairs them with local ones", () => {
    const d = planDrawing(plan);
    expect(d.left.map((p) => p.key)).toEqual([incomingKey(0), incomingKey(1)]);
    expect(d.right.map((p) => p.key)).toEqual(["l1", "l2"]);
    expect(d.pairs).toEqual([{ left: incomingKey(0), right: "l1" }]);
    const paired = pairedKeys(d);
    expect([...paired.left]).toEqual([incomingKey(0)]);
    expect(paired.right.has("l2")).toBe(false);
  });

  it("counts actions", () => {
    expect(actionCounts(plan.events)).toEqual({ new: 1, update: 1, unchanged: 0, skip: 1 });
  });

  it("spans every drawn time, padded", () => {
    const d = planDrawing(plan);
    const span = timeExtent(d)!;
    const lo = Date.parse("2026-11-01T00:00:00Z");
    const hi = Date.parse("2026-11-02T00:00:00Z");
    expect(span.start).toBeCloseTo(lo - (hi - lo) / 20);
    expect(span.end).toBeCloseTo(hi + (hi - lo) / 20);
    expect(timeExtent({ left: [], right: [], pairs: [] })).toBeNull();
  });
});

describe("the matching drawing", () => {
  it("keeps the server's ids and pairs", () => {
    const m = matchingSchema.parse({
      catalogue: "regional", with: "main", volcano: "volcano1", start: "2026-11-01T00:00:00Z", end: "2026-12-01T00:00:00Z", match: { time_s: 10, distance_km: 30, magnitude: 1 },
      counts: { left: 1, right: 1, both: 1, only_left: 0, only_right: 0 },
      left: [pt("x", "2026-11-01T00:00:00Z", -7.5, 100.4)], right: [pt("y", "2026-11-01T00:00:02Z", -7.5, 100.4)],
      pairs: [{ left: "x", right: "y", dt_s: -2, distance_km: null, dmag: null }],
      summary: { median_dt_s: -2, median_distance_km: null, median_dmag: null },
    });
    expect(matchingDrawing(m).pairs).toEqual([{ left: "x", right: "y" }]);
  });
});

describe("tolerances", () => {
  it("parses positive values within the server's limits", () => {
    expect(parseTolerance({ time_s: "10", distance_km: "30", magnitude: "0.5" })).toEqual({ time_s: 10, distance_km: 30, magnitude: 0.5 });
    expect(parseTolerance({ time_s: "", distance_km: "30", magnitude: "1" })).toBeNull();
    expect(parseTolerance({ time_s: "0", distance_km: "30", magnitude: "1" })).toBeNull();
    expect(parseTolerance({ time_s: "301", distance_km: "30", magnitude: "1" })).toBeNull();
    expect(parseTolerance({ time_s: "10", distance_km: "30", magnitude: "6" })).toBeNull();
  });
});
