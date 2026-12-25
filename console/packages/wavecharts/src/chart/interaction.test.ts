import { describe, expect, it } from "vitest";
import { scrolledEnd, WheelSteps, WHEEL_PX_PER_ROW } from "./helicorder/scroll";
import { heldScales, lockKey } from "./seismogram/scaleLock";
import { nearestCandidate } from "./seismogram/candidates";
import { rowStart } from "../time";

const TZ = "Asia/Jakarta";
const ROW = 30 * 60_000;

describe("helicorder scrolling", () => {
  const now = Date.UTC(2026, 10, 28, 7, 10, 0);
  it("moves older by whole rows and names the row by its last instant", () => {
    const e = scrolledEnd(null, -2, ROW, TZ, now)!;
    expect(e).toBe(rowStart(now, ROW, TZ) - 2 * ROW + ROW - 1);
    expect(scrolledEnd(e, -1, ROW, TZ, now)).toBe(e - ROW);
  });
  it("returns to live once it reaches the row containing now", () => {
    const e = scrolledEnd(null, -3, ROW, TZ, now);
    expect(scrolledEnd(e, 2, ROW, TZ, now)).not.toBeNull();
    expect(scrolledEnd(e, 3, ROW, TZ, now)).toBeNull();
    expect(scrolledEnd(e, 100, ROW, TZ, now)).toBeNull();
    expect(scrolledEnd(null, 1, ROW, TZ, now)).toBeNull();
  });
  it("accumulates small wheel deltas into rows and drops them on a change of direction", () => {
    const w = new WheelSteps();
    expect(w.add(-15)).toBe(0);
    expect(w.add(-15)).toBe(0);
    expect(w.add(-15)).toBe(-1);
    expect(w.add(30)).toBe(0); // direction changed: the older remainder is dropped
    expect(w.add(WHEEL_PX_PER_ROW * 2.5)).toBe(3); // 30 + 100 px
  });
});

describe("seismogram held scale", () => {
  const ids = ["a", "b"];
  const loud = [{ centre: 0, half: 1000 }, { centre: 5, half: 400 }];
  const quiet = [{ centre: 1, half: 10 }, { centre: 2, half: 8 }];
  const key = lockKey(ids, "bp:1:10", "track");

  it("keeps the scale fitted to the window while the view moves to quiet data", () => {
    const first = heldScales(null, key, ids, loud, "track", true);
    expect(first.scales.map((s) => s.half)).toEqual([1000, 400]);
    const panned = heldScales(first.lock, key, ids, quiet, "track", true);
    expect(panned.scales.map((s) => s.half)).toEqual([1000, 400]);
    expect(panned.scales.map((s) => s.centre)).toEqual([1, 2]); // the offset follows the data
  });
  it("shares one held scale across tracks in shared mode", () => {
    const k = lockKey(ids, null, "shared");
    const first = heldScales(null, k, ids, loud, "shared", true);
    expect(first.scales.map((s) => s.half)).toEqual([1000, 1000]);
    expect(heldScales(first.lock, k, ids, quiet, "shared", true).scales.map((s) => s.half)).toEqual([1000, 1000]);
  });
  it("does not hold a scale until the window has loaded", () => {
    const partial = heldScales(null, key, ids, quiet, "track", false);
    expect(partial.lock).toBeNull();
    expect(heldScales(partial.lock, key, ids, loud, "track", true).scales[0]!.half).toBe(1000);
  });
  it("fits again when the filter, channels or mode change", () => {
    const first = heldScales(null, key, ids, loud, "track", true);
    const other = lockKey(ids, null, "track");
    expect(heldScales(first.lock, other, ids, quiet, "track", true).scales[0]!.half).toBe(10);
  });
  it("holds a track that had no data only once it has some", () => {
    const first = heldScales(null, key, ids, [loud[0]!, null], "track", true);
    expect(first.scales[1]!.half).toBe(1);
    expect(heldScales(first.lock, key, ids, quiet, "track", true).scales[1]!.half).toBe(8);
  });
});

describe("seismogram candidates", () => {
  const cands = [
    { id: "a", sid: "S1", phase: "P", time: 1000 },
    { id: "b", sid: "S1", phase: "S", time: 1600 },
    { id: "c", sid: "S2", phase: "P", time: 1010 },
  ];
  it("takes the nearest on the cursor's stream within the tolerance", () => {
    expect(nearestCandidate(cands, ["S1"], 1100, 400)?.id).toBe("a");
    expect(nearestCandidate(cands, ["S1"], 1500, 400)?.id).toBe("b");
    expect(nearestCandidate(cands, ["S2"], 1100, 400)?.id).toBe("c");
    expect(nearestCandidate(cands, ["S1"], 3000, 400)).toBeNull();
    expect(nearestCandidate(cands, ["S3"], 1000, 400)).toBeNull();
  });
});
