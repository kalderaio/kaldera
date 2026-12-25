import { describe, expect, it } from "vitest";
import { assign, fitTiles, fittingLayout, gridOf, heldStill, parseWall, swap, tileCount, tilePolicy, wallParams, wallQuery } from "./layout";

const CAMS = ["feed:a", "S1", "S2", "S3", "S4"];

describe("layouts", () => {
  it("places every tile of each layout inside its grid, without overlap", () => {
    for (const l of ["1", "2x2", "3x3", "4x4", "1+5"] as const) {
      const g = gridOf(l);
      const seen = new Set<string>();
      for (const p of g.places)
        for (let c = p.col; c < p.col + p.colSpan; c++)
          for (let r = p.row; r < p.row + p.rowSpan; r++) {
            expect(c).toBeLessThanOrEqual(g.cols);
            expect(r).toBeLessThanOrEqual(g.rows);
            expect(seen.has(`${c},${r}`)).toBe(false);
            seen.add(`${c},${r}`);
          }
      expect(seen.size).toBe(g.cols * g.rows);
    }
    expect([tileCount("1"), tileCount("2x2"), tileCount("3x3"), tileCount("4x4"), tileCount("1+5")]).toEqual([1, 4, 9, 16, 6]);
    expect(gridOf("1+5").places[0]).toEqual({ col: 1, row: 1, colSpan: 2, rowSpan: 2 });
  });
  it("picks the smallest layout that fits", () => {
    expect([1, 3, 5, 6, 7, 10, 30].map(fittingLayout)).toEqual(["1", "2x2", "1+5", "1+5", "3x3", "4x4", "4x4"]);
  });
});

describe("wall state in the address", () => {
  it("defaults to every camera in a fitting layout", () => {
    expect(parseWall(new URLSearchParams(), null, CAMS)).toEqual({ layout: "1+5", tiles: [...CAMS, null], focus: null });
  });
  it("reads layout, tiles and focus, dropping unknown cameras and keeping empty tiles", () => {
    const s = parseWall(new URLSearchParams("layout=2x2&tiles=S2,,gone,S1&focus=3"), null, CAMS);
    expect(s).toEqual({ layout: "2x2", tiles: ["S2", null, null, "S1"], focus: 3 });
    expect(parseWall(new URLSearchParams("layout=2x2&focus=9"), null, CAMS).focus).toBeNull();
  });
  it("uses the remembered wall only when the address has no layout", () => {
    const stored = "layout=1&tiles=S3";
    expect(parseWall(new URLSearchParams(), stored, CAMS)).toMatchObject({ layout: "1", tiles: ["S3"] });
    expect(parseWall(new URLSearchParams("layout=2x2"), stored, CAMS).layout).toBe("2x2");
  });
  it("round-trips through the address, keeping other parameters", () => {
    const s = { layout: "3x3" as const, tiles: ["feed:a", null, "S1", null, null, null, null, null, null], focus: 2 };
    const p = wallParams(new URLSearchParams("wall=1"), s);
    expect(p.get("wall")).toBe("1");
    expect(p.get("tiles")).toBe("feed:a,,S1");
    expect(parseWall(p, null, CAMS)).toEqual(s);
    expect(wallQuery(s)).toBe("layout=3x3&tiles=feed%3Aa%2C%2CS1");
    expect(wallParams(p, { ...s, focus: null }).has("focus")).toBe(false);
  });
});

describe("assigning cameras", () => {
  it("fills free tiles with cameras not yet shown and trims extra tiles", () => {
    expect(fitTiles(["S2", null], 4, CAMS)).toEqual(["S2", "feed:a", "S1", "S3"]);
    expect(fitTiles(["S1", "S2", "S3"], 1, CAMS)).toEqual(["S1"]);
  });
  it("never shows a camera twice: assigning one already shown swaps the two tiles", () => {
    expect(assign(["S1", "S2", "S3"], 0, "S3")).toEqual(["S3", "S2", "S1"]);
    expect(assign(["S1", null], 1, "S4")).toEqual(["S1", "S4"]);
    expect(assign(["S1", "S2"], 1, null)).toEqual(["S1", null]);
    expect(swap(["S1", "S2", null], 0, 2)).toEqual([null, "S2", "S1"]);
  });
});

describe("bandwidth", () => {
  it("plays live video on few tiles or the focused one, and slows stills as tiles multiply", () => {
    expect(tilePolicy("2x2", 3, null)).toEqual({ video: true, full: false, refreshMs: 15_000 });
    expect(tilePolicy("3x3", 4, null)).toEqual({ video: false, full: false, refreshMs: 30_000 });
    expect(tilePolicy("4x4", 4, null).refreshMs).toBe(60_000);
    expect(tilePolicy("4x4", 4, 4)).toEqual({ video: true, full: true, refreshMs: 15_000 });
    expect(tilePolicy("2x2", 1, 0).video).toBe(false);
    expect(tilePolicy("1+5", 0, null).video).toBe(true);
    expect(tilePolicy("1+5", 1, null).video).toBe(false);
  });
  it("holds a still until its refresh time has passed", () => {
    const a = heldStill(null, "x", 0, 30_000);
    expect(a).toEqual({ sha: "x", at: 0 });
    expect(heldStill(a, "y", 10_000, 30_000)).toBe(a);
    expect(heldStill(a, "y", 30_000, 30_000)).toEqual({ sha: "y", at: 30_000 });
    expect(heldStill(a, null, 99_000, 30_000)).toBe(a);
  });
});
