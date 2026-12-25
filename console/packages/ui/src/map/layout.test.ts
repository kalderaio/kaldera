import { describe, expect, it } from "vitest";
import { compass8, bearingDeg, edgePoint, placeLabels, splitDistant, toScreen, zoomAt } from "./layout";

const summit = { id: "v", kind: "volcano", lon: 100.4457, lat: -7.5407 };
const st = (id: string, lon: number, lat: number) => ({ id, kind: "station", lon, lat });
const office = { id: "o", kind: "office", lon: 100.37, lat: -7.78 }; // Main City, ~26 km south

describe("splitDistant", () => {
  it("fits the monitoring network and leaves a distant office out as an edge marker", () => {
    const pts = [summit, st("s1", 100.4368, -7.5462), st("s2", 100.46, -7.52), { id: "p", kind: "post", lon: 100.41, lat: -7.52 }, office];
    const { core, distant } = splitDistant(pts);
    expect(distant.map((p) => p.id)).toEqual(["o"]);
    expect(core).toHaveLength(4);
  });
  it("keeps everything when the office is near, or when there is no network to fit", () => {
    expect(splitDistant([summit, st("s1", 100.43, -7.55), { id: "o", kind: "office", lon: 100.44, lat: -7.56 }]).distant).toEqual([]);
    expect(splitDistant([office, summit]).distant).toEqual([]);
  });
  it("names the direction of a distant place from the network", () => {
    expect(compass8(bearingDeg(summit, office))).toBe("S");
  });
});

describe("edgePoint", () => {
  it("clamps a far point to the inset viewport edge along the ray from the centre", () => {
    expect(edgePoint({ x: 100, y: 50 }, { x: 100, y: 500 }, 200, 100, 10)).toEqual({ x: 100, y: 90 });
    const e = edgePoint({ x: 100, y: 50 }, { x: 400, y: 50 }, 200, 100, 10);
    expect(e).toEqual({ x: 190, y: 50 });
  });
});

describe("placeLabels", () => {
  it("places labels without overlapping each other or markers, and hides what cannot fit", () => {
    const items = [
      { id: "a", x: 100, y: 100, text: "Pos Pengamatan Alpha" },
      { id: "b", x: 104, y: 102, text: "ST01" },
      { id: "c", x: 108, y: 98, text: "Volcano 1" },
    ];
    const m = placeLabels(items, 400, 300);
    const boxes = [...m.values()].filter(Boolean);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    // Distinct positions for the labels that were placed.
    const keys = boxes.map((b) => `${Math.round(b!.x)},${Math.round(b!.y)}`);
    expect(new Set(keys).size).toBe(keys.length);
    // In a tiny viewport, nothing fits and every label is hidden.
    const tiny = placeLabels([{ id: "x", x: 5, y: 5, text: "A very long place name" }], 30, 30);
    expect(tiny.get("x")).toBeNull();
    // An obstacle (the zoom buttons) pushes a label to another position.
    const free = placeLabels([{ id: "a", x: 100, y: 100, text: "ST01" }], 400, 300).get("a")!;
    const moved = placeLabels([{ id: "a", x: 100, y: 100, text: "ST01" }], 400, 300, { obstacles: [{ x: free.x - 2, y: free.y - 14, w: 40, h: 16 }] }).get("a")!;
    expect(moved.x !== free.x || moved.y !== free.y).toBe(true);
  });
});

describe("zoom and pan", () => {
  it("zooms about a point and keeps it fixed, and resets the pan at the minimum zoom", () => {
    const v = zoomAt({ k: 1, tx: 0, ty: 0 }, 2, { x: 300, y: 100 }, 960, 560);
    const before = { x: 300, y: 100 };
    // The base point that was under the cursor stays under it.
    const base = { x: (before.x - 480) / 1 + 480, y: (before.y - 280) / 1 + 280 };
    const after = toScreen(base, v, 960, 560);
    expect(after.x).toBeCloseTo(300, 6);
    expect(after.y).toBeCloseTo(100, 6);
    expect(zoomAt(v, 0.25, { x: 0, y: 0 }, 960, 560)).toEqual({ k: 1, tx: 0, ty: 0 });
    expect(zoomAt({ k: 8, tx: 0, ty: 0 }, 2, { x: 480, y: 280 }, 960, 560).k).toBe(8);
  });
});
