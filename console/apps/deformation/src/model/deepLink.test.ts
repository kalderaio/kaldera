import { describe, expect, it } from "vitest";
import { linkWindow } from "./deepLink";
import { parseRange } from "./range";

const NOW = Date.parse("2026-12-01T10:20:00Z");
const link = (q: string) => linkWindow(new URLSearchParams(q), NOW)?.toString() ?? null;

describe("deformation deep links", () => {
  it("leaves an address without start or end alone", () => {
    expect(link("station=T01&range=1y")).toBeNull();
  });

  it("turns start and end into whole days, keeping the rest", () => {
    expect(link("station=T01&start=2026-06-01T03:00:00Z&end=2026-06-30T12:00:00Z")).toBe("station=T01&from=2026-06-01&to=2026-06-30");
    expect(link("start=2026-06-01T00:00:00Z&end=2026-07-01T00:00:00Z")).toBe("from=2026-06-01&to=2026-06-30");
    const r = parseRange(linkWindow(new URLSearchParams("start=2026-06-01T03:00:00Z&end=2026-06-30T12:00:00Z"), NOW)!, NOW);
    expect(r).toEqual({ preset: null, from: "2026-06-01T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z" });
  });

  it("widens a short window to a week ending on its last day, and cuts a future end at now", () => {
    expect(link("start=2026-06-10T00:00:00Z&end=2026-06-11T06:00:00Z")).toBe("from=2026-06-05&to=2026-06-11");
    expect(link("start=2026-11-01T00:00:00Z&end=2027-02-01T00:00:00Z")).toBe("from=2026-11-01&to=2026-12-01");
  });

  it("drops bad, reversed or future windows, and defers to the workspace's own", () => {
    expect(link("station=T01&start=soon&end=2026-06-11T00:00:00Z")).toBe("station=T01");
    expect(link("start=2026-06-11T00:00:00Z&end=2026-06-10T00:00:00Z")).toBe("");
    expect(link("start=2027-01-01T00:00:00Z&end=2027-02-01T00:00:00Z")).toBe("");
    expect(link("range=1y&start=2026-06-01T00:00:00Z&end=2026-06-30T00:00:00Z")).toBe("range=1y");
  });
});
