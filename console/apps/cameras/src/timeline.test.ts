import { describe, expect, it } from "vitest";
import { bucketFor, captureMatrix, cells, fractionOf, level, snap, timeAt } from "./timeline";

const H = 3600_000;

describe("timeline bucketing", () => {
  it("lists every bucket of the window, aligned, with empty ones as 0", () => {
    const c = cells([{ start: "2026-12-05T01:00:00Z", files: 4 }], "2026-12-05T00:20:00Z", "2026-12-05T03:00:00Z", 3600);
    expect(c.map((x) => [new Date(x.start).toISOString().slice(11, 16), x.files])).toEqual([["00:00", 0], ["01:00", 4], ["02:00", 0]]);
  });
  it("maps time to position and back, clamped to the window", () => {
    expect(fractionOf(15, 10, 30)).toBe(0.25);
    expect(fractionOf(99, 10, 30)).toBe(1);
    expect(timeAt(0.5, 0, 24 * H)).toBe(12 * H);
    expect(timeAt(-1, 0, 10)).toBe(0);
    expect(snap(12 * H + 599_999, 600_000)).toBe(12 * H + 0);
  });
  it("picks round buckets: minutes for short windows, hours (at most 1000) for long ones", () => {
    expect(bucketFor(H)).toBe(60);
    expect(bucketFor(6 * H)).toBe(300);
    expect(bucketFor(24 * H)).toBe(900);
    expect(bucketFor(7 * 24 * H)).toBe(2 * 3600);
    expect(bucketFor(400 * 24 * H, 96) / 3600).toBeGreaterThanOrEqual(10);
    expect((400 * 24 * H) / (bucketFor(400 * 24 * H) * 1000)).toBeLessThanOrEqual(1000);
  });
  it("builds the captures matrix in the order asked, with totals and the busiest cell", () => {
    const m = captureMatrix(
      [{ sid: "b", buckets: [{ start: "2026-12-05T01:00:00Z", files: 8 }] }, { sid: "a", buckets: [{ start: "2026-12-05T00:00:00Z", files: 2 }] }],
      ["a", "b", "c"],
      "2026-12-05T00:00:00Z",
      "2026-12-05T02:00:00Z",
      3600,
    );
    expect(m.rows.map((r) => [r.sid, r.total, r.cells.map((x) => x.files)])).toEqual([["a", 2, [2, 0]], ["b", 8, [0, 8]], ["c", 0, [0, 0]]]);
    expect(m.max).toBe(8);
    expect(m.columns).toHaveLength(2);
  });
  it("shades in quartiles of the busiest, keeping any capture visible", () => {
    expect([0, 1, 2, 5, 8].map((n) => level(n, 8))).toEqual([0, 1, 1, 3, 4]);
    expect(level(3, 0)).toBe(0);
  });
});
