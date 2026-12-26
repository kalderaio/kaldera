import { describe, expect, it } from "vitest";
import { binAt, gridFrom, makeGrid, shifted, stepFor, toBins, transform, windowOf } from "./grid";
import { addSeries, allSeries, emptySpec, fromTemplate, moveSeries, removeSeries, specSchema, toTemplate, type NewSeries } from "./spec";
import { maxLag, relation, scan, spearman, strongest } from "./stats";
import { BUILT_IN } from "./templates";
import { fitLanes, HEADER } from "../board/plot";

const at = (s: string) => Date.parse(s) / 1000;
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648 - 0.5;
};
const make = (n: number, f: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i));
const NAN = Number.NaN;

describe("grid", () => {
  it("cuts days at the volcano's midnight", () => {
    const g = makeGrid(at("2026-05-01T03:00:00Z"), at("2026-05-03T03:00:00Z"), "day", "Asia/Jakarta");
    expect(g.edges[0]).toBe(at("2026-04-30T17:00:00Z"));
    expect(g.n).toBe(3);
    expect(binAt(g, at("2026-05-01T16:59:59Z"))).toBe(0);
    expect(binAt(g, at("2026-05-01T17:00:00Z"))).toBe(1);
    expect(binAt(g, g.edges[0]! - 1)).toBe(-1);
    expect(binAt(g, g.edges[3]!)).toBe(3);
  });

  it("keeps whole days when the clocks change", () => {
    const g = makeGrid(at("2026-03-07T12:00:00Z"), at("2026-03-10T12:00:00Z"), "day", "America/Anchorage");
    const hours = Array.from(g.edges.slice(1), (e, i) => (e - g.edges[i]!) / 3600);
    expect(hours).toEqual([24, 23, 24, 24]);
  });

  it("starts weeks on Monday and lays another period over with as many bins", () => {
    const g = makeGrid(at("2026-05-07T00:00:00Z"), at("2026-05-21T00:00:00Z"), "week", "UTC");
    expect(new Date(g.edges[0]! * 1000).getUTCDay()).toBe(1);
    expect(gridFrom(at("2025-05-07T00:00:00Z"), g).n).toBe(g.n);
  });

  it("leaves a gap where nothing was measured", () => {
    const g = makeGrid(0, 4 * 86_400, "day", "UTC");
    const raw = { t: [10, 20, 2 * 86_400 + 5], v: [1, 3, 7] };
    expect(Array.from(toBins(raw, g, "sum"))).toEqual([4, NAN, 7, NAN]);
    expect(Array.from(toBins(raw, g, "mean"))).toEqual([2, NAN, 7, NAN]);
    expect(Array.from(toBins(raw, g, "max"))).toEqual([3, NAN, 7, NAN]);
  });

  it("transforms and shifts without inventing values", () => {
    const x = Float64Array.from([2, NAN, 3, 5]);
    expect(Array.from(transform(x, "cumulative"))).toEqual([2, NAN, 5, 10]);
    expect(Array.from(transform(x, "change"))).toEqual([0, NAN, 1, 3]);
    expect(Array.from(shifted(x, 1))).toEqual([NAN, 2, NAN, 3]);
    expect(Array.from(shifted(x, -1))).toEqual([NAN, 3, 5, NAN]);
  });

  it("takes hours for short windows only, and never a future end", () => {
    expect(stepFor("auto", 0, 7 * 86_400)).toBe("hour");
    expect(stepFor("hour", 0, 90 * 86_400)).toBe("day");
    expect(windowOf({ kind: "fixed", from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z" }, at("2026-02-01T00:00:00Z")).to).toBe(at("2026-02-01T00:00:00Z"));
  });
});

describe("relationship", () => {
  it("compares ranks", () => {
    expect(spearman([1, 2, 3, 4], [1, 8, 27, 1000])).toBeCloseTo(1);
    expect(spearman([1, 2, 2, 4], [4, 3, 3, 1])).toBeCloseTo(-1);
  });

  it("finds that the second follows the first by four steps", () => {
    const r = random(7);
    const a = make(100, () => r());
    const b = make(100, (i) => (i < 4 ? 0 : a[i - 4]! + 0.2 * r()));
    const best = strongest(scan(a, b, maxLag(100, "day")))!;
    expect(best.lag).toBe(4);
    expect(best.verdict).toBe("together");
    expect(relation(b, a, -4).verdict).toBe("together");
  });

  it.each([["day after day", (v: Float64Array) => v], ["as running totals", (v: Float64Array) => transform(v, "cumulative")], ["smoothed", (v: Float64Array) => transform(v, "smooth")]])("rarely relates unrelated series, %s", (_name, shown) => {
    let wrong = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed * 977);
      // Each day resembles the one before, as measurements do.
      const walk = () => {
        let v = 0;
        return make(90, () => (v = 0.7 * v + r()));
      };
      const [a, b] = [shown(walk()), shown(walk())];
      if (["together", "opposite"].includes(strongest(scan(a, b, 22))!.verdict)) wrong++;
    }
    expect(wrong / 200).toBeLessThan(0.1);
  });

  it("warns when two series only share a trend", () => {
    const r = random(3);
    const a = make(90, (i) => i + 4 * r());
    const b = make(90, (i) => 2 * i + 9 * r());
    expect(relation(a, b, 0).drift).toBe(true);
    const c = make(90, (i) => a[i]! * 2 + r());
    expect(relation(a, c, 0)).toMatchObject({ verdict: "together", drift: false });
  });

  it("says why it cannot tell", () => {
    expect(relation(make(10, (i) => i), make(10, (i) => i), 0).verdict).toBe("few");
    expect(relation(make(40, (i) => i), make(40, () => 1), 0).verdict).toBe("flat");
  });
});

describe("composition", () => {
  const tilt: NewSeries = { source: "tilt", target: "ST01:radial", slot: 0, style: "line" };
  const rain: NewSeries = { source: "rain", target: "r1", slot: 0, style: "bars" };
  const both = addSeries(addSeries(emptySpec(), tilt), rain);

  it("moves a series over another lane and back into its own", () => {
    const [a, b] = allSeries(both);
    const one = moveSeries(both, b!.id, both.lanes[0]!.id);
    expect(one.lanes).toHaveLength(1);
    expect(new Set(allSeries(one).map((s) => s.color)).size).toBe(2);
    expect(moveSeries(one, a!.id, null).lanes).toHaveLength(2);
  });

  it("forgets the pair when one of its series goes", () => {
    const [a, b] = allSeries(both);
    expect(removeSeries({ ...both, pair: { a: a!.id, b: b!.id, lag: 2 } }, a!.id).pair).toBeNull();
  });

  it("keeps the volcano's dates and notes out of a template, and fills it in at another", () => {
    const [a, b] = allSeries(both);
    const spec = { ...both, pair: { a: a!.id, b: b!.id, lag: 2 }, range: { kind: "fixed" as const, from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" }, notes: [{ id: "n", from: "", to: "", text: "x" }] };
    const kept = toTemplate(spec, 31);
    expect(kept).toMatchObject({ range: { kind: "last", days: 31 }, notes: [], compare: null });
    const there = fromTemplate(kept, (s) => (s === "tilt" ? [{ id: "ZZ9:radial" }] : [{ id: "r7" }]));
    expect(allSeries(there.spec).map((s) => s.target)).toEqual(["ZZ9:radial", "r7"]);
    expect(there.spec.pair?.lag).toBe(2);
    const less = fromTemplate(kept, (s) => (s === "tilt" ? [{ id: "ZZ9:radial" }] : []));
    expect(less.missing).toEqual(["rain"]);
    expect(less.spec.pair).toBeNull();
  });

  it("has built-in templates the service would accept", () => {
    for (const { spec } of BUILT_IN) {
      expect(specSchema.parse(spec)).toEqual(spec);
      expect(new Set(allSeries(spec).map((s) => s.id)).size).toBe(allSeries(spec).length);
    }
  });
});

describe("lane heights", () => {
  const three = [{ height: "medium" }, { height: "medium" }, { height: "small" }] as const;
  it("fills the room without flattening or stretching the lanes", () => {
    const used = fitLanes([...three], 500) * (116 + 116 + 72) + 3 * HEADER;
    expect(used).toBeCloseTo(500);
    expect(fitLanes([...three], 80)).toBe(0.5);
    expect(fitLanes([...three], 5000)).toBe(2.2);
    expect(fitLanes([...three], 0)).toBe(1);
  });
});
