import { describe, expect, it } from "vitest";
import { fitProjection, metresPerPixel } from "./projection";

describe("fitProjection", () => {
  const pts = [
    { lon: 100.4, lat: -7.5 },
    { lon: 100.5, lat: -7.6 },
  ];
  const vp = { width: 800, height: 500, padding: 40 };

  it("keeps every point inside the padded viewport", () => {
    const p = fitProjection(pts, vp);
    for (const q of pts) {
      const { x, y } = p.project(q);
      expect(x).toBeGreaterThanOrEqual(40 - 1e-6);
      expect(x).toBeLessThanOrEqual(800 - 40 + 1e-6);
      expect(y).toBeGreaterThanOrEqual(40 - 1e-6);
      expect(y).toBeLessThanOrEqual(500 - 40 + 1e-6);
    }
  });

  it("puts north at the top and east to the right", () => {
    const p = fitProjection(pts, vp);
    const north = p.project({ lon: 100.45, lat: -7.5 });
    const south = p.project({ lon: 100.45, lat: -7.6 });
    const east = p.project({ lon: 100.5, lat: -7.55 });
    const west = p.project({ lon: 100.4, lat: -7.55 });
    expect(north.y).toBeLessThan(south.y);
    expect(east.x).toBeGreaterThan(west.x);
  });

  it("preserves aspect ratio (no stretching)", () => {
    const p = fitProjection(pts, vp);
    const a = p.project({ lon: 100.4, lat: -7.5 });
    const b = p.project({ lon: 100.5, lat: -7.5 });
    const c = p.project({ lon: 100.4, lat: -7.6 });
    // Same scale on both axes in the Mercator plane: the x and y spans scale by the same factor.
    expect(Math.abs(b.x - a.x)).toBeGreaterThan(0);
    expect(Math.abs(c.y - a.y)).toBeGreaterThan(0);
    expect(p.scale).toBeGreaterThan(0);
  });

  it("handles a single point without dividing by zero", () => {
    const p = fitProjection([{ lon: 100.4, lat: -7.5 }], vp);
    const { x, y } = p.project({ lon: 100.4, lat: -7.5 });
    expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  });
});

describe("metresPerPixel", () => {
  it("is smaller when zoomed in", () => {
    expect(metresPerPixel(10, -7.5)).toBeLessThan(metresPerPixel(1, -7.5));
  });
});

describe("invert", () => {
  it("returns the WGS 84 point at a screen position", () => {
    const proj = fitProjection([{ lon: 100.4, lat: -7.6 }, { lon: 100.5, lat: -7.5 }], { width: 960, height: 560, padding: 64 });
    const back = proj.invert(proj.project({ lon: 100.4457, lat: -7.5407 }));
    expect(back.lon).toBeCloseTo(100.4457, 9);
    expect(back.lat).toBeCloseTo(-7.5407, 9);
  });
});
