import { describe, expect, it } from "vitest";
import { keyStep, moveBaseline, moveRect, newBody, nextRoiId, outline, problems, rectFromDrag, resizeRect, hourSpan, ageOpacity } from "./model";

describe("editing on the still", () => {
  it("makes a region from a drag in any direction, inside the image", () => {
    expect(rectFromDrag({ x: 0.6, y: 0.5 }, { x: 0.4, y: 0.2 })).toEqual({ x: 0.4, y: 0.2, w: 0.2, h: 0.3 });
    expect(rectFromDrag({ x: -0.2, y: 0.9 }, { x: 0.1, y: 1.4 })).toEqual({ x: 0, y: 0.9, w: 0.1, h: 0.1 });
  });

  it("moves a region without leaving the image and resizes it to at least 1%", () => {
    const r = { id: "a", name: "a", kind: "rockfall" as const, x: 0.8, y: 0.1, w: 0.15, h: 0.2 };
    expect(moveRect(r, 0.2, -0.5)).toMatchObject({ x: 0.85, y: 0 });
    expect(resizeRect(r, 0.3, -0.5)).toMatchObject({ w: 0.2, h: 0.01 });
  });

  it("moves a baseline end, or the whole line kept inside", () => {
    const b = { x0: 0.2, y0: 0.7, x1: 0.8, y1: 0.7, search: 0.4 };
    expect(moveBaseline(b, "start", -0.3, 0.01)).toMatchObject({ x0: 0, y0: 0.71, x1: 0.8 });
    expect(moveBaseline(b, "end", 0.1, 0)).toMatchObject({ x1: 0.9 });
    expect(moveBaseline(b, "line", 0.5, 0.5)).toEqual({ x0: 0.4, y0: 1, x1: 1, y1: 1, search: 0.4 });
  });

  it("steps by a tenth of a percent, or a percent with Shift", () => {
    expect(keyStep("ArrowLeft", false)).toEqual({ dx: -0.001, dy: 0 });
    expect(keyStep("ArrowDown", true)).toEqual({ dx: 0, dy: 0.01 });
    expect(keyStep("Enter", false)).toBeNull();
  });

  it("names new regions without clashing", () => {
    expect(nextRoiId([])).toBe("r1");
    expect(nextRoiId([{ id: "r1" }, { id: "r3" }] as never)).toBe("r2");
  });
});

describe("what the service would refuse", () => {
  it("accepts the defaults", () => expect(problems(newBody("vol1", "", false))).toEqual([]));

  it("finds a short or steep foot and bad regions", () => {
    const b = newBody("vol1", "", false);
    b.baseline = { x0: 0.5, y0: 0.2, x1: 0.52, y1: 0.8, search: 0.4 };
    b.rois = [
      { id: "a", name: "", kind: "rockfall", x: 0.95, y: 0, w: 0.1, h: 0.005 },
      { id: "a", name: "", kind: "rockfall", x: 0, y: 0, w: 0.1, h: 0.1 },
      { id: "bad id", name: "", kind: "rockfall", x: 0, y: 0, w: 0.1, h: 0.1 },
    ];
    expect(problems(b).sort()).toEqual(["baselineShort", "baselineSteep", "roiDuplicate", "roiId", "roiOutside", "roiSmall"]);
  });

  it("starts a thermal camera with a dark sky", () => {
    expect(newBody("vol1", "T", true)).toMatchObject({ kind: "thermal", sky: "dark", baseline: { search: 0.4 } });
  });
});

describe("outlines", () => {
  it("inverts the service's measurement: the middle of the foot at zero height, a top straight above", () => {
    const b = { x0: 0.25, y0: 0.75, x1: 0.75, y1: 0.75, search: 0.4 };
    const W = 1001;
    const H = 801;
    const mpp = (2 * 5000 * Math.tan(Math.PI / 8)) / W;
    const len = 0.5 * (W - 1) * mpp;
    const pts = outline({ x_m: [-len / 2, 0, len / 2], h_m: [0, 100 * mpp, 0] }, b, 5000, 45, W, H);
    expect(pts[0]!.x).toBeCloseTo(0.25, 6);
    expect(pts[0]!.y).toBeCloseTo(0.75, 6);
    expect(pts[1]!.x).toBeCloseTo(0.5, 6);
    expect(pts[1]!.y).toBeCloseTo(0.75 - 100 / (H - 1), 6);
    expect(pts[2]!.x).toBeCloseTo(0.75, 6);
  });

  it("draws nothing without the outline or the image size", () => {
    const b = { x0: 0.25, y0: 0.75, x1: 0.75, y1: 0.75, search: 0.4 };
    expect(outline({}, b, 5000, 45, 1000, 800)).toEqual([]);
    expect(outline({ x_m: [0], h_m: [1] }, b, 5000, 45, 0, 0)).toEqual([]);
  });

  it("fades older outlines", () => {
    expect(ageOpacity(0, 5)).toBeCloseTo(0.2);
    expect(ageOpacity(4, 5)).toBe(1);
    expect(ageOpacity(0, 1)).toBe(1);
  });

  it("spans whole hours", () => {
    expect(hourSpan(24, Date.parse("2026-11-20T10:20:00Z"))).toEqual({ from: "2026-11-19T11:00:00.000Z", to: "2026-11-20T11:00:00.000Z" });
  });
});
