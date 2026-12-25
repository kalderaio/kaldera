import { describe, expect, it } from "vitest";
import { angleDiff, bearingTo, compass8, corrColour, countChanges, destination, localXY, niceStep, niceTicks, setIn, span, windowPoints } from "./model";
import type { Windows } from "./api";

describe("geometry", () => {
  it("goes out along a bearing and comes back with the same bearing and distance", () => {
    const p = destination(100.4, -7.5, 37, 4500);
    const b = bearingTo({ lon: 100.4, lat: -7.5 }, p);
    expect(b.azimuth_deg).toBeCloseTo(37, 3);
    expect(b.distance_km).toBeCloseTo(4.5, 4);
  });

  it("wraps longitude across the antimeridian", () => {
    expect(destination(179.99, 0, 90, 5000).lon).toBeLessThan(-179);
  });

  it("places elements in metres east and north of their centre", () => {
    const xy = localXY([
      { lon: 100, lat: -7 },
      { lon: 100.001, lat: -7 },
      { lon: 100.0005, lat: -6.999 },
    ]);
    expect(xy[1]!.x - xy[0]!.x).toBeCloseTo(110.4, 0);
    expect(xy[2]!.y - xy[0]!.y).toBeCloseTo(111.2, 0);
    expect(xy.reduce((s, p) => s + p.x, 0)).toBeCloseTo(0, 6);
    expect(localXY([])).toEqual([]);
  });

  it("takes the short way round for angle differences", () => {
    expect(angleDiff(10, 350)).toBe(20);
    expect(angleDiff(350, 10)).toBe(-20);
    expect(angleDiff(180, 0)).toBe(180);
    expect(angleDiff(0, 180)).toBe(180);
    expect(compass8(359)).toBe(0);
    expect(compass8(225)).toBe(5);
  });
});

describe("scales", () => {
  it("picks round steps", () => {
    expect(niceStep(73)).toBe(50);
    expect(niceStep(19)).toBe(10);
    expect(niceStep(0.3)).toBe(0.2);
    expect(niceStep(0)).toBe(1);
    expect(niceTicks(0, 10)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(niceTicks(0.3, 1.1, 4)).toEqual([0.4, 0.6, 0.8, 1]);
    expect(niceTicks(5, 5)).toEqual([5]);
  });

  it("colours correlation from grey to red, clamped", () => {
    expect(corrColour(0)).toBe("rgb(139,151,166)");
    expect(corrColour(-1)).toBe("rgb(139,151,166)");
    expect(corrColour(1)).toBe("rgb(225,29,72)");
    expect(corrColour(2)).toBe("rgb(225,29,72)");
  });
});

const windows = (n: number): Windows => ({
  array_id: "IS-A",
  from: "2026-11-20T00:00:00Z",
  to: "2026-11-20T01:00:00Z",
  step_s: 5,
  window_s: 20,
  t: Array.from({ length: n }, (_, i) => 1_763_596_800_000 + i * 5000),
  baz_deg: Array.from({ length: n }, (_, i) => (i * 7) % 360),
  velocity_m_s: Array.from({ length: n }, () => 340),
  correlation: Array.from({ length: n }, (_, i) => (i % 10) / 10),
  rms_pa: Array.from({ length: n }, () => 0.02),
});

describe("windows", () => {
  it("keeps everything under budget, weakest drawn first", () => {
    const p = windowPoints(windows(20));
    expect(p).toHaveLength(20);
    expect(p[0]!.corr).toBe(0);
    expect(p[19]!.corr).toBe(0.9);
  });

  it("drops weak windows first and then strides when over budget", () => {
    expect(windowPoints(windows(100), 60).every((p) => p.corr >= 0.5)).toBe(true);
    expect(windowPoints(windows(100), 60)).toHaveLength(50);
    expect(windowPoints(windows(1000), 100).length).toBeLessThanOrEqual(100);
    expect(windowPoints(undefined)).toEqual([]);
  });

  it("spans whole minutes back from now", () => {
    const s = span(6, Date.parse("2026-11-20T12:00:30Z"));
    expect(s).toEqual({ from: "2026-11-20T06:01:00.000Z", to: "2026-11-20T12:01:00.000Z" });
  });
});

describe("documents", () => {
  it("counts changed leaves", () => {
    expect(countChanges({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 3] } })).toBe(1);
    expect(countChanges({ a: 1 }, { a: 1, b: 2 })).toBe(1);
    expect(countChanges({ a: 1 }, { a: 1 })).toBe(0);
  });

  it("sets and removes a key without touching the rest", () => {
    const o = { window_s: 20, step_s: 5 };
    expect(setIn(o, "window_s", 30)).toEqual({ window_s: 30, step_s: 5 });
    expect(setIn(o, "window_s", undefined)).toEqual({ step_s: 5 });
    expect(setIn(undefined, "x", 1)).toEqual({ x: 1 });
    expect(o.window_s).toBe(20);
  });
});
