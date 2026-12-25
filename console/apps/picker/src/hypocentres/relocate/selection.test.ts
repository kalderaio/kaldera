import { describe, expect, it } from "vitest";
import { eventsInLasso, histogram, insidePolygon, shiftsOf, skippedByReason, stats, thinPath, type Pt } from "./selection";

const square: Pt[] = [[0, 0], [2, 0], [2, 2], [0, 2]];

describe("lasso", () => {
  it("tells inside from outside, also for a concave ring", () => {
    expect(insidePolygon([1, 1], square)).toBe(true);
    expect(insidePolygon([3, 1], square)).toBe(false);
    const u: Pt[] = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]];
    expect(insidePolygon([1.5, 2], u)).toBe(false);
    expect(insidePolygon([0.5, 2], u)).toBe(true);
  });

  it("takes each event once, even with several origins inside", () => {
    const marks = [{ id: "a", x: 1, y: 1 }, { id: "a", x: 1.2, y: 1 }, { id: "b", x: 5, y: 5 }, { id: "c", x: 0.5, y: 1.5 }];
    expect(eventsInLasso(marks, square)).toEqual(["a", "c"]);
    expect(eventsInLasso(marks, square.slice(0, 2))).toEqual([]);
  });

  it("thins a drawn path to spaced corners, at most a limit", () => {
    const path: Pt[] = Array.from({ length: 100 }, (_, i) => [i * 0.01, 0]);
    expect(thinPath(path, 0.1).length).toBe(10);
    expect(thinPath(path, 0, 20).length).toBe(20);
  });
});

describe("run results", () => {
  const summit = { latitude: -7.54, longitude: 100.44 };
  const at = (dLatKm: number, depth: number) => ({ latitude: summit.latitude + dLatKm / 111.19, longitude: summit.longitude, depth_km: depth });

  it("measures each relocated event's move from where it was", () => {
    const s = shiftsOf(
      [
        { event_id: "a", before: at(0, 2), origin: at(0.5, 2.3) },
        { event_id: "b", before: at(0, 2), origin: null },
        { event_id: "c", before: null, origin: at(1, 1) },
      ],
      summit,
    );
    expect(s.map((x) => x.id)).toEqual(["a"]);
    expect(s[0]!.horizontalKm).toBeCloseTo(0.5, 2);
    expect(s[0]!.depthKm).toBeCloseTo(0.3);
  });

  it("bins shifts and sums them up", () => {
    const h = histogram([0, 0.1, 0.5, 1], 4);
    expect(h.width).toBe(0.25);
    expect(h.counts).toEqual([2, 0, 1, 1]);
    expect(stats([0.3, null, 0.1, 0.2])).toEqual({ median: 0.2, max: 0.3 });
    expect(stats([null])).toEqual({ median: null, max: null });
  });

  it("counts the skipped by reason", () => {
    expect(skippedByReason([{ skipped: "" }, { skipped: "not_clustered" }, { skipped: "changed" }, { skipped: "not_clustered" }])).toEqual([["not_clustered", 2], ["changed", 1]]);
  });
});
