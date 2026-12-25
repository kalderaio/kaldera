import { describe, expect, it } from "vitest";
import { chartScale, dailyRate, flowAt, niceCeil, plateauOf, projectStorage } from "./projection";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12);
const GB = 1e9;

describe("a camera's flow", () => {
  it("grows for ever without a retention", () => {
    expect(flowAt({ bytes: 10, perDay: 2, deleteAfterDays: 0 }, 30, 3)).toBe(70);
  });

  it("levels off at the retained days plus the deletion delay", () => {
    const f = { bytes: 10, perDay: 2, deleteAfterDays: 7 };
    expect(flowAt(f, 2, 3)).toBe(14);
    expect(flowAt(f, 100, 3)).toBe(20);
  });

  it("drops what is already too old once the delay has passed", () => {
    const f = { bytes: 100, perDay: 2, deleteAfterDays: 7 };
    expect(flowAt(f, 1, 3)).toBe(102);
    expect(flowAt(f, 3, 3)).toBe(20);
  });

  it("has a plateau only when every flow is deleted", () => {
    expect(plateauOf([{ bytes: 5, perDay: 1, deleteAfterDays: 10 }, { bytes: 3, perDay: 0, deleteAfterDays: 0 }], 2)).toBe(15);
    expect(plateauOf([{ bytes: 5, perDay: 1, deleteAfterDays: 0 }], 2)).toBeNull();
  });
});

describe("storage projection", () => {
  it("finds the day the store fills when recordings are kept", () => {
    const p = projectStorage({ now: NOW, capacity: 1000 * GB, used: 400 * GB, otherPerDay: 0, flows: [{ bytes: 100 * GB, perDay: 10 * GB, deleteAfterDays: 0 }], deleteDelayDays: 3 });
    expect(p.fullAt).toBe(NOW + 60 * DAY);
    expect(p.full).toBe(false);
    expect(p.cameraPlateau).toBeNull();
    expect(p.horizonDays).toBe(78);
    expect(p.points[0]).toEqual({ t: NOW, used: 400 * GB, camera: 100 * GB });
    expect(p.points.at(-1)!.t).toBe(NOW + 78 * DAY);
  });

  it("never fills when retention levels recordings off below capacity", () => {
    const p = projectStorage({ now: NOW, capacity: 1000 * GB, used: 400 * GB, otherPerDay: 0, flows: [{ bytes: 100 * GB, perDay: 10 * GB, deleteAfterDays: 30 }], deleteDelayDays: 3, years: 2 });
    expect(p.fullAt).toBeNull();
    expect(p.cameraPlateau).toBe(330 * GB);
    expect(p.horizonDays).toBe(730);
    expect(p.points.at(-1)!.used).toBe(630 * GB);
  });

  it("still fills from other files' growth, between whole days", () => {
    const p = projectStorage({ now: NOW, capacity: 100, used: 50, otherPerDay: 4, flows: [], deleteDelayDays: 0 });
    expect(p.fullAt).toBe(NOW + 12.5 * DAY);
  });

  it("reports a full store, and nothing without a capacity", () => {
    expect(projectStorage({ now: NOW, capacity: 100, used: 120, otherPerDay: 0, flows: [], deleteDelayDays: 0 }).full).toBe(true);
    const unknown = projectStorage({ now: NOW, capacity: 0, used: 120, otherPerDay: 1, flows: [], deleteDelayDays: 0 });
    expect(unknown.fullAt).toBeNull();
    expect(unknown.full).toBe(false);
  });
});

describe("daily rate", () => {
  const day = (n: number) => new Date(Math.floor(NOW / DAY) * DAY - n * DAY).toISOString();
  it("averages whole days before today", () => {
    const b = [{ start: day(0), bytes: 999 }, { start: day(1), bytes: 30 }, { start: day(2), bytes: 10 }, { start: day(40), bytes: 1000 }];
    expect(dailyRate(b, NOW, null, 10)).toBe(4);
  });

  it("counts only days since the stream began", () => {
    const b = [{ start: day(1), bytes: 30 }, { start: day(2), bytes: 10 }];
    expect(dailyRate(b, NOW, day(2), 29)).toBe(20);
    expect(dailyRate(b, NOW, day(0), 29)).toBe(0);
  });
});

describe("chart scale", () => {
  it("fits the axis to the use when the capacity is far above it, and marks the capacity off the chart", () => {
    const s = chartScale(3 * GB, 40_000 * GB);
    expect(s).toEqual({ top: 5 * GB, capacityInScale: false, peakShare: 3 / 40_000 });
  });

  it("draws the capacity to scale once use comes near it, or with no capacity known", () => {
    expect(chartScale(500 * GB, 1000 * GB)).toMatchObject({ capacityInScale: true, peakShare: 0.5 });
    expect(chartScale(500 * GB, 1000 * GB).top).toBeCloseTo(1080 * GB);
    expect(chartScale(1200 * GB, 1000 * GB).top).toBeCloseTo(1296 * GB);
    expect(chartScale(7 * GB, 0)).toEqual({ top: 10 * GB, capacityInScale: false, peakShare: null });
    expect(chartScale(0, 0).top).toBe(1);
  });

  it("rounds up to 1, 2 or 5 times a power of ten", () => {
    expect([0.7, 1, 1.3, 3, 7.5, 12, 0].map(niceCeil)).toEqual([1, 1, 2, 5, 10, 20, 0]);
  });
});
