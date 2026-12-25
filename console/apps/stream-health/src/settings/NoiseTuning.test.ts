import { describe, expect, it } from "vitest";
import { bandProblems, MAX_BANDS, PERIOD_MAX, PERIOD_MIN } from "./NoiseTuning";

describe("bandProblems", () => {
  it("accepts QC's defaults and no list at all", () => {
    expect(bandProblems(undefined)).toEqual([]);
    expect(bandProblems([{ name: "cultural", min_period_s: 0.1, max_period_s: 1 }, { name: "microseism-secondary", min_period_s: 2, max_period_s: 8 }])).toEqual([]);
    expect(bandProblems([{ name: "grid", min_period_s: PERIOD_MIN, max_period_s: PERIOD_MAX }])).toEqual([]);
  });

  it("flags what QC refuses", () => {
    expect(bandProblems([{ name: "a", min_period_s: 1, max_period_s: 2 }, { name: "a", min_period_s: 1, max_period_s: 2 }])).toEqual(["noise.bands[1].name"]);
    expect(bandProblems([{ name: " ", min_period_s: 1, max_period_s: 2 }])).toEqual(["noise.bands[0].name"]);
    expect(bandProblems([{ name: "a", min_period_s: 2, max_period_s: 1 }])).toEqual(["noise.bands[0].period"]);
    expect(bandProblems([{ name: "a", min_period_s: Number.NaN, max_period_s: 1 }])).toEqual(["noise.bands[0].period"]);
    expect(bandProblems([{ name: "a", min_period_s: 1, max_period_s: 300 }])).toEqual(["noise.bands[0].period"]);
    const many = Array.from({ length: MAX_BANDS + 1 }, (_, i) => ({ name: `b${i}`, min_period_s: 1, max_period_s: 2 }));
    expect(bandProblems(many)).toEqual(["noise.bands"]);
  });
});
