import { describe, expect, it } from "vitest";
import { acrossSlice, cellIndices, contours, ellipsoidBasis, ellipsoidOf, gridOf, groundAt, groundProfile, heightRange, hillshade, inSlice, nearestMark, ramp, sliceEnds, timeWindow, toWorld, type Grid, type Vec3 } from "./maths";

/** A square grid of side n over ±half km with the height given by `f`. */
function grid(n: number, half: number, f: (x: number, y: number) => number): Grid {
  const step = (2 * half) / (n - 1);
  const up = new Float32Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) up[r * n + c] = f(-half + c * step, -half + r * step);
  return { x0: -half, y0: -half, step, cols: n, rows: n, up };
}
const length = (v: Vec3) => Math.hypot(...v);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("projection", () => {
  it("sends east, north and up to the renderer's x, −z and y", () => {
    expect(toWorld(1, 2, 3)).toEqual([1, 3, -2]);
  });
});

describe("terrain grid", () => {
  const dto = { e0_m: -1000, n0_m: -1000, step_m: 1000, cols: 3, rows: 3, elevation_m: [0, 100, 200, 100, 200, 300, 200, 300, null] };

  it("converts metres to km and moves the grid to the page's summit", () => {
    const g = gridOf(dto, { x: 0.5, y: -0.25 })!;
    expect([g.x0, g.y0, g.step]).toEqual([-0.5, -1.25, 1]);
    expect(groundAt(g, 0, -0.75)).toBeCloseTo(0.1, 6); // the middle of its south-west cell
    expect(heightRange(g)![1]).toBeCloseTo(0.3, 6);
  });

  it("refuses a grid whose size does not match its heights", () => {
    expect(gridOf({ ...dto, cols: 4 })).toBeNull();
    expect(gridOf({ ...dto, cols: 1, rows: 9 })).toBeNull();
  });

  it("interpolates between points, and gives nothing outside or beside a hole", () => {
    const g = gridOf(dto)!;
    expect(groundAt(g, -0.5, -0.5)).toBeCloseTo(0.1, 6);
    expect(groundAt(g, 1.01, 0)).toBeNull();
    expect(groundAt(g, 0.5, 0.5)).toBeNull();
  });

  it("covers the known cells with triangles that face up, and leaves holes open", () => {
    const g = gridOf(dto)!;
    const index = cellIndices(g);
    expect(index.length).toBe(3 * 6); // four cells, one of them beside the hole
    const at = (i: number) => toWorld(g.x0 + (i % 3) * g.step, g.y0 + Math.floor(i / 3) * g.step, 0);
    for (let k = 0; k < index.length; k += 3) {
      const [a, b, c] = [at(index[k]!), at(index[k + 1]!), at(index[k + 2]!)];
      const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
      expect(up).toBeGreaterThan(0);
    }
  });

  it("lights slopes that face north-west and shades those that face south-east", () => {
    const flat = hillshade(grid(5, 1, () => 1))[12]!;
    const facing = hillshade(grid(5, 1, (x, y) => (x - y) * 0.5))[12]!; // falls to the north-west
    const away = hillshade(grid(5, 1, (x, y) => (y - x) * 0.5))[12]!;
    expect(flat).toBeCloseTo(Math.SQRT1_2, 6);
    expect(facing).toBeGreaterThan(flat);
    expect(away).toBeLessThan(flat);
  });

  it("draws contours at their own height", () => {
    const { stepKm, lines } = contours(grid(41, 2, (x, y) => 2 - Math.hypot(x, y)));
    expect(stepKm).toBeGreaterThan(0);
    expect(lines.length).toBeGreaterThan(4);
    for (const l of lines) for (let i = 0; i < l.xy.length; i += 2) expect(2 - Math.hypot(l.xy[i]!, l.xy[i + 1]!)).toBeCloseTo(l.up, 1);
    expect(contours(grid(5, 1, () => 1)).lines).toEqual([]);
  });
});

describe("slicing plane", () => {
  it("measures across the plane, positive to the right of its direction", () => {
    const north = { azimuth: 0, offset: 0, thickness: 1 };
    expect(acrossSlice(2, 5, north)).toEqual({ along: 5, across: 2 });
    const east = { azimuth: 90, offset: 0.5, thickness: 1 };
    expect(acrossSlice(3, -2, east).along).toBeCloseTo(3, 9);
    expect(acrossSlice(3, -2, east).across).toBeCloseTo(1.5, 9);
  });

  it("keeps what lies within half the thickness on either side", () => {
    const s = { azimuth: 0, offset: 1, thickness: 0.4 };
    expect([0.79, 0.81, 1.19, 1.21].map((x) => inSlice(x, 9, s))).toEqual([false, true, true, false]);
  });

  it("ends at the box, and is null when it misses it", () => {
    const [a, b] = sliceEnds({ azimuth: 45, offset: 0, thickness: 1 }, 4)!;
    [...a, ...b].forEach((v, i) => expect(v).toBeCloseTo(i < 2 ? -4 : 4, 9));
    expect(sliceEnds({ azimuth: 0, offset: 5, thickness: 1 }, 4)).toBeNull();
  });

  it("follows the ground along the plane and skips what is unknown", () => {
    const g = grid(21, 2, (x) => (x > 1 ? NaN : x));
    const line = groundProfile(g, { azimuth: 90, offset: 0, thickness: 1 }, 2, 40);
    expect(line.length).toBeGreaterThan(20);
    for (const [x, , up] of line) expect(up).toBeCloseTo(x, 5);
    expect(Math.max(...line.map((p) => p[0]))).toBeLessThanOrEqual(1);
  });
});

describe("uncertainty ellipsoid", () => {
  it("points its longer axis along the azimuth, square to the others", () => {
    const e = ellipsoidOf({ semi_major_km: 0.8, semi_minor_km: 0.3, azimuth_deg: 90, depth_uncertainty_km: 1.2 })!;
    const [major, vertical, minor] = ellipsoidBasis(e);
    toWorld(0.8, 0, 0).forEach((v, i) => expect(major[i]).toBeCloseTo(v, 9)); // due east
    expect([major, vertical, minor].map(length).map((v) => +v.toFixed(9))).toEqual([0.8, 1.2, 0.3]);
    expect(dot(major, minor)).toBeCloseTo(0, 9);
    expect(dot(major, vertical)).toBeCloseTo(0, 9);
  });

  it("is round sideways without the shorter axis, and absent when a part is unknown", () => {
    expect(ellipsoidOf({ semi_major_km: 0.5, depth_uncertainty_km: 1 })).toEqual({ major: 0.5, minor: 0.5, vertical: 1, azimuth: 0 });
    expect(ellipsoidOf({ semi_major_km: null, depth_uncertainty_km: 1 })).toBeNull();
    expect(ellipsoidOf({ semi_major_km: 0.5, depth_uncertainty_km: null })).toBeNull();
  });
});

describe("choosing and time", () => {
  it("takes the front mark under the pointer, else the closest within reach", () => {
    const marks = [
      { i: 0, px: 100, py: 100, depth: 0.9, r: 6 },
      { i: 1, px: 104, py: 100, depth: 0.5, r: 6 },
      { i: 2, px: 200, py: 100, depth: 0.1, r: 3 },
    ];
    expect(nearestMark(marks, 100, 100)).toBe(1); // it covers the centre of the one behind it
    expect(nearestMark(marks, 95, 100)).toBe(0);
    expect(nearestMark(marks, 206, 100)).toBe(2);
    expect(nearestMark(marks, 150, 100)).toBeNull();
  });

  it("shows everything until the time, or only the last part before it", () => {
    expect(timeWindow(0.6, 1)).toEqual([0, 0.6]);
    expect(timeWindow(0.6, 0.2)[0]).toBeCloseTo(0.4, 9);
    expect(timeWindow(0.1, 0.2)).toEqual([0, 0.1]);
  });

  it("runs a colour scale from its first stop to its last", () => {
    expect(ramp(["#000000", "#ffffff"], -1)).toEqual([0, 0, 0]);
    expect(ramp(["#000000", "#ffffff"], 0.5)).toEqual([0.5, 0.5, 0.5]);
    expect(ramp(["#000000", "#ffffff"], 2)).toEqual([1, 1, 1]);
  });
});
