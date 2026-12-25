import { describe, expect, it } from "vitest";
import { radiationP } from "@openkaldera/wavecharts";
import { compressionShare, dcTensor, decompose, eigen, hudson, momentMagnitude, perturbed, radiation, radiationGrid, toGcmt, toNed, type Ned } from "./momentTensor";

const diag = (a: number, b: number, c: number): Ned => [
  [a, 0, 0],
  [0, b, 0],
  [0, 0, c],
];

/** A diagonal tensor turned so its axes are not the coordinate axes. */
function rotated(a: number, b: number, c: number): Ned {
  const t = 0.7;
  const p = 0.4;
  const rz = [
    [Math.cos(t), -Math.sin(t), 0],
    [Math.sin(t), Math.cos(t), 0],
    [0, 0, 1],
  ];
  const rx = [
    [1, 0, 0],
    [0, Math.cos(p), -Math.sin(p)],
    [0, Math.sin(p), Math.cos(p)],
  ];
  const mul = (x: number[][], y: number[][]) => x.map((r, i) => y[0]!.map((_, j) => r.reduce((s, _v, k) => s + x[i]![k]! * y[k]![j]!, 0)));
  const r = mul(rz, rx);
  const rt = r[0]!.map((_, i) => r.map((row) => row[i]!));
  return mul(mul(r, diag(a, b, c) as unknown as number[][]), rt) as unknown as Ned;
}

describe("moment tensor", () => {
  it("round-trips GCMT and north-east-down", () => {
    const g = { mrr: 1, mtt: 2, mpp: 3, mrt: 4, mrp: 5, mtp: 6 };
    expect(toGcmt(toNed(g))).toEqual(g);
  });

  it("finds eigenvalues of a turned tensor", () => {
    const e = eigen(rotated(3, 1, -2)).values;
    expect(e[0]).toBeCloseTo(3, 9);
    expect(e[1]).toBeCloseTo(1, 9);
    expect(e[2]).toBeCloseTo(-2, 9);
  });

  it("radiates as the double couple of its fault", () => {
    for (const [s, d, r] of [
      [30, 60, 90],
      [120, 45, -60],
      [200, 80, 10],
    ] as const) {
      const m = dcTensor(s, d, r);
      for (const [az, to] of [
        [10, 30],
        [100, 70],
        [250, 50],
        [300, 85],
      ] as const) {
        const a = radiationP({ strike: s, dip: d, rake: r }, az, to);
        if (Math.abs(a) > 1e-3) expect(Math.sign(radiation(m, az, to))).toBe(Math.sign(a));
      }
    }
  });

  it("decomposes pure sources", () => {
    const dc = decompose(dcTensor(10, 50, 30));
    expect(dc.dc).toBeCloseTo(1, 9);
    expect(dc.iso).toBeCloseTo(0, 9);
    expect(dc.clvd).toBeCloseTo(0, 9);
    expect(decompose(diag(1, 1, 1)).iso).toBeCloseTo(1, 9);
    expect(decompose(diag(-1, -1, -1)).iso).toBeCloseTo(-1, 9);
    expect(decompose(rotated(2, -1, -1)).clvd).toBeCloseTo(1, 9);
    expect(decompose(rotated(-2, 1, 1)).clvd).toBeCloseTo(-1, 9);
    const mixed = decompose(rotated(3, 1, 1));
    expect(Math.abs(mixed.iso) + Math.abs(mixed.clvd) + mixed.dc).toBeCloseTo(1, 9);
    expect(mixed.iso).toBeGreaterThan(0);
  });

  it("places sources on the Hudson plot", () => {
    const at = (m: Ned) => {
      const h = hudson(m);
      return [Number(h.u.toFixed(6)) + 0, Number(h.v.toFixed(6)) + 0];
    };
    expect(at(dcTensor(40, 70, -20))).toEqual([0, 0]);
    expect(at(diag(1, 1, 1))).toEqual([0, 1]);
    expect(at(diag(-2, -2, -2))).toEqual([0, -1]);
    expect(at(rotated(2, -1, -1))).toEqual([-1, 0]);
    expect(at(rotated(-2, 1, 1))).toEqual([1, 0]);
    const crack = hudson(rotated(3, 1, 1));
    expect(crack.u).toBeCloseTo(-4 / 9, 6);
    expect(crack.v).toBeCloseTo(5 / 9, 6);
    const closing = hudson(rotated(-3, -1, -1));
    expect(closing.u).toBeCloseTo(4 / 9, 6);
    expect(closing.v).toBeCloseTo(-5 / 9, 6);
  });

  it("keeps every source inside the diamond", () => {
    for (let i = 0; i < 50; i++) {
      const a = Math.sin(i * 1.3) * 3;
      const b = Math.cos(i * 0.7) * 2;
      const c = Math.sin(i * 2.1 + 1);
      const { u, v } = hudson(rotated(a, b, c));
      // |v| ≤ 1 and inside the four edges of the skewed diamond.
      expect(Math.abs(v)).toBeLessThanOrEqual(1 + 1e-9);
      expect(v + u / 2).toBeLessThanOrEqual(1 + 1e-9);
      expect(v + u / 2).toBeGreaterThanOrEqual(-1 - 1e-9);
      expect(v - u).toBeLessThanOrEqual(1 + 1e-9);
      expect(v - u).toBeGreaterThanOrEqual(-1 - 1e-9);
    }
  });

  it("shades an explosion fully and a double couple half", () => {
    expect(compressionShare(radiationGrid(diag(1, 1, 1), 40))).toBe(1);
    expect(compressionShare(radiationGrid(diag(-1, -1, -1), 40))).toBe(0);
    expect(compressionShare(radiationGrid(dcTensor(0, 90, 0), 80))).toBeCloseTo(0.5, 1);
  });

  it("draws the same uncertainty cloud each time", () => {
    const m = { mrr: 1, mtt: -1, mpp: 0, mrt: 0, mrp: 0, mtp: 0 };
    const a = perturbed(m, [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], 20);
    expect(a).toHaveLength(20);
    expect(perturbed(m, [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], 20)).toEqual(a);
    expect(perturbed(m, [0, 0, 0, 0, 0, 0])).toEqual([]);
  });

  it("gives Mw from M0", () => {
    expect(momentMagnitude(10 ** 16.1)).toBeCloseTo(4.667, 3);
  });
});
