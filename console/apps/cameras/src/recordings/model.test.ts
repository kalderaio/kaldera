import { describe, expect, it } from "vitest";
import { bandWindow, bufferRows, clipGroup, clipWindowError, dragWindow, effective, gapBoxes, overrideError, parseDays, ruleErrors, spanBoxes, splitList, newRule } from "./model";
import { buffers, retention } from "./fixtures";
import type { RetentionDefaults } from "./api";

const H = 3_600_000;
const at = (h: number) => new Date(Date.UTC(2026, 11, 20) + h * H).toISOString();
const T0 = Date.UTC(2026, 11, 20);

describe("band layout", () => {
  it("clips spans to the window, merges overlaps and returns fractions", () => {
    const boxes = spanBoxes([{ from: at(6), to: at(9) }, { from: at(-2), to: at(1) }, { from: at(8), to: at(10) }, { from: at(20), to: at(30) }], T0, T0 + 24 * H);
    expect(boxes.map((b) => [b.left * 24, b.width * 24].map((v) => Math.round(v * 1000) / 1000))).toEqual([[0, 1], [6, 4], [20, 4]]);
    expect(gapBoxes(boxes).map((g) => [g.left * 24, g.width * 24].map((v) => Math.round(v)))).toEqual([[1, 5], [10, 10]]);
  });

  it("drops empty and reversed spans, so an empty buffer is one gap", () => {
    const boxes = spanBoxes([{ from: at(5), to: at(5) }, { from: at(6), to: at(4) }], T0, T0 + 24 * H);
    expect(boxes).toEqual([]);
    expect(gapBoxes(boxes)).toEqual([{ left: 0, width: 1 }]);
  });

  it("spans every band from the oldest recording to now, at most two weeks back", () => {
    const now = T0;
    const rows = bufferRows(buffers(now).stations as never);
    expect(rows.map((r) => r.station_id)).toEqual(["POS1", "ST01"]);
    expect(bandWindow(rows, now)).toEqual({ from: now - 7 * 24 * H, to: now });
    expect(bandWindow(rows, now, 2)).toEqual({ from: now - 2 * 24 * H, to: now });
    expect(bandWindow([], now)).toEqual({ from: now - 24 * H, to: now });
  });
});

describe("clip windows", () => {
  const now = T0;
  it("accepts up to an hour, ending at most an hour ahead", () => {
    expect(clipWindowError(now - H, now, now)).toBeNull();
    expect(clipWindowError(now, now - 1, now)).toBe("order");
    expect(clipWindowError(now - 2 * H, now, now)).toBe("tooLong");
    expect(clipWindowError(now + H + 60_000, now + H + 120_000, now)).toBe("future");
    expect(clipWindowError(NaN, now, now)).toBe("order");
  });

  it("orders a drag and cuts it to an hour from where it started", () => {
    expect(dragWindow(now, now + 3 * H)).toEqual({ from: now, to: now + H });
    expect(dragWindow(now, now - 3 * H)).toEqual({ from: now - H, to: now });
    expect(dragWindow(now, now + 600_000)).toEqual({ from: now, to: now + 600_000 });
  });

  it("groups states for the filter", () => {
    expect(["queued", "waiting", "uploading", "done", "cancelled", "partial", "missing", "failed", "expired"].map((s) => clipGroup(s as never))).toEqual([
      "active", "active", "active", "finished", "finished", "problems", "problems", "problems", "problems",
    ]);
  });
});

describe("retention", () => {
  const d = retention().defaults as RetentionDefaults;
  it("takes each value from the override, else the class", () => {
    expect(effective(d, undefined, "clip")).toEqual({ cold: 7, delete: 90, coldSet: false, deleteSet: false });
    expect(effective(d, { sid: "x", cold_after_days: null, delete_after_days: 30, updated_by: "", updated_at: null }, "still")).toEqual({ cold: 30, delete: 30, coldSet: false, deleteSet: true });
  });

  it("reads blank as the default and rejects what is not whole days", () => {
    expect(parseDays("")).toBeNull();
    expect(parseDays(" 14 ")).toBe(14);
    expect(parseDays("0")).toBe(0);
    expect(parseDays("1.5")).toBeUndefined();
    expect(parseDays("-3")).toBeUndefined();
  });

  it("wants cold storage before deletion", () => {
    expect(overrideError(null, null, d.classes.clip)).toBeNull();
    expect(overrideError(null, 5, d.classes.clip)).toBe("coldAfterDelete");
    expect(overrideError(0, 5, d.classes.clip)).toBeNull();
    expect(overrideError(undefined, 5, d.classes.clip)).toBe("days");
  });
});

describe("clip trigger rules", () => {
  it("passes a complete rule", () => {
    expect(ruleErrors(newRule("volcano1", ["S"], "r"))).toEqual([]);
  });

  it("names every problem", () => {
    const r = { ...newRule("", [], "r"), pre_seconds: 3000, post_seconds: 900, min_magnitude: 12 };
    expect(ruleErrors(r)).toEqual(["volcano", "cameras", "window", "magnitude"]);
    expect(ruleErrors({ ...newRule("volcano1", ["S"], "r"), pre_seconds: -1 })).toEqual(["seconds"]);
    expect(ruleErrors({ ...newRule("volcano1", ["S"], "r"), pre_seconds: 0, post_seconds: 0 })).toEqual(["window"]);
    expect(ruleErrors({ ...newRule("volcano1", ["S"], "r"), source: "alarm", min_magnitude: 99 })).toEqual([]);
  });

  it("splits lists on commas and lines", () => {
    expect(splitList(" VT, MP\nVT,, LF ")).toEqual(["VT", "MP", "LF"]);
  });
});
