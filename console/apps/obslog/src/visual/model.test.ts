import { describe, expect, it } from "vitest";
import { obslogData, SIGNED_REPORT } from "../test/fixtures";
import { snapshotSchema, type Snapshot } from "../api/schemas";
import { bearingName, flankMetres, heightTop, project } from "./geometry";
import { binOf, levelPerBin } from "./PeriodStrip";

describe("what a post sees", () => {
  it("puts east on the left when looking south, and a flow away from the post behind the summit", () => {
    expect(project("E", 180).side).toBe(-1);
    expect(project("W", 180).side).toBe(1);
    expect(project("N", 180)).toMatchObject({ toward: 1, hidden: false });
    expect(project("S", 180)).toMatchObject({ toward: -1, hidden: true });
  });

  it("names bearings and scales the drawing", () => {
    expect(bearingName(0)).toBe("N");
    expect(bearingName(-45)).toBe("NW");
    expect(bearingName(200)).toBe("S");
    expect(flankMetres([1200])).toBe(5000);
    expect(flankMetres([7000])).toBe(9000);
    expect(heightTop(null)).toBe(1000);
    expect(heightTop(3000)).toBe(4000);
  });
});

describe("the period strip", () => {
  const base = snapshotSchema.parse(obslogData().reports.find((r) => r.id === SIGNED_REPORT)!.data);
  const at = (i: number) => base.bins[i]!;

  it("carries the level in force from each change on", () => {
    const s: Snapshot = { ...base, level: { ...base.level, status: "ok", at_start: "normal", changes: [{ level: "waspada", previous: "normal", at: at(5) }] } };
    const lv = levelPerBin(s);
    expect(lv[4]).toBe("normal");
    expect(lv[5]).toBe("waspada");
    expect(lv.at(-1)).toBe("waspada");
  });

  it("finds the bin of an instant", () => {
    expect(binOf(base, at(3))).toBe(3);
    expect(binOf(base, new Date(Date.parse(at(3)) + 60_000).toISOString())).toBe(3);
  });
});
