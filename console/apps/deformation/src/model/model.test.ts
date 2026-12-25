import { describe, expect, it } from "vitest";
import { azimuth, errorEllipse, fromLocal, radialTangential, toLocal } from "./geo";
import { parseRange, presetRange, rangeParams, spanDays } from "./range";
import { extent, timeTicks, valueTicks } from "./ticks";

const NOW = Date.parse("2026-12-01T10:20:00Z");

describe("window", () => {
  it("defaults to the last 90 days, ending at the next hour so queries stay put", () => {
    const r = parseRange(new URLSearchParams(), NOW);
    expect(r.preset).toBe("90d");
    expect(r.to).toBe("2026-12-01T11:00:00.000Z");
    expect(spanDays(r)).toBe(90);
  });
  it("reads presets and day spans, and ignores nonsense", () => {
    expect(parseRange(new URLSearchParams("range=1y"), NOW).preset).toBe("1y");
    const d = parseRange(new URLSearchParams("from=2026-06-01&to=2026-06-30"), NOW);
    expect(d).toEqual({ preset: null, from: "2026-06-01T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z" });
    expect(parseRange(new URLSearchParams("from=2026-06-01&to=2026-06-02"), NOW).preset).toBe("90d");
    expect(parseRange(new URLSearchParams("range=5y"), NOW).preset).toBe("90d");
  });
  it("round-trips a zoomed span through the address", () => {
    const p = rangeParams({ from: Date.parse("2026-03-01T00:00:00Z"), to: Date.parse("2026-04-01T00:00:00Z") });
    expect(p).toEqual({ range: "", from: "2026-03-01", to: "2026-03-31" });
    expect(presetRange("30d", NOW).preset).toBe("30d");
  });
});

describe("geometry for drawing", () => {
  const origin = { lon: 100.4457, lat: -7.5407 };
  it("converts to local metres and back", () => {
    const p = { lon: 100.4621, lat: -7.5216 };
    const back = fromLocal(toLocal(p, origin), origin);
    expect(back.lon).toBeCloseTo(p.lon, 9);
    expect(back.lat).toBeCloseTo(p.lat, 9);
    expect(toLocal(p, origin).n).toBeGreaterThan(2000);
  });
  it("resolves vectors radially and gives azimuths clockwise from north", () => {
    expect(radialTangential({ e: 0, n: 10 }, { e: 0, n: 1000 }, { e: 0, n: 0 }).radial).toBeCloseTo(10);
    expect(radialTangential({ e: 5, n: 0 }, { e: 0, n: 1000 }, { e: 0, n: 0 }).tangential).toBeCloseTo(5);
    expect(azimuth({ e: 0, n: 0 }, { e: 1, n: 0 })).toBeCloseTo(90);
  });
  it("orients error ellipses along the larger sigma", () => {
    const e = errorEllipse(1, 3, 0);
    expect(e.major).toBeCloseTo(3);
    expect(e.minor).toBeCloseTo(1);
    expect(e.azimuth % 180).toBeCloseTo(0);
    expect(errorEllipse(3, 1).azimuth).toBeCloseTo(90);
  });
});

describe("axes", () => {
  it("gives round value ticks without negative zero", () => {
    const t = valueTicks(-0.4, 6.3);
    expect(t).toContain(0);
    expect(Object.is(t.find((v) => v === 0), -0)).toBe(false);
    expect(extent([1, 1])[1] - extent([1, 1])[0]).toBeGreaterThan(1);
  });
  it("uses hours, weeks or months by span", () => {
    expect(timeTicks(NOW - 3 * 3_600_000, NOW).length).toBeGreaterThan(2);
    const months = timeTicks(Date.parse("2026-01-01"), Date.parse("2026-12-01"));
    expect(months.every((t) => new Date(t.t).getUTCDate() === 1)).toBe(true);
  });
});
