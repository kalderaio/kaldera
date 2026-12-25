import { describe, expect, it } from "vitest";
import type { Criterion } from "../api/schemas";
import { cleanRule, gaugeFill, needed, ruleProblems, runs, slugId, withKind, type Kind } from "./rules";

const KINDS: Kind[] = [
  { kind: "event_rate", unit: "events/h", source: "events", station: "none", count: true, bin_s: 3600, waves: [] },
  { kind: "rsam", unit: "counts", source: "fdsnws", station: "required", count: false, bin_s: 0, waves: [] },
  { kind: "tilt", unit: "µrad", source: "deformation", station: "optional", count: false, bin_s: 0, waves: [] },
  { kind: "dr", unit: "cm²", source: "fdsnws", station: "required", count: false, bin_s: 0, waves: ["surface", "body"] },
];
const rule = (p: Partial<Criterion> = {}): Criterion => ({ id: "r", display_name: "R", description: "", enabled: true, severity: "high", match: "all", hold_h: 0, conditions: [{ input: { kind: "event_rate" }, measure: "count", window_h: 24, op: ">", value: 10 }], ...p });

describe("rule model", () => {
  it("makes ids from names, unique among the taken", () => {
    expect(slugId("VT swarm + RSAM", [])).toBe("vt-swarm-rsam");
    expect(slugId("VT swarm", ["vt-swarm", "vt-swarm-2"])).toBe("vt-swarm-3");
    expect(slugId("—", [])).toBe("rule");
  });

  it("keeps only what a kind takes when the kind changes", () => {
    const c = { input: { kind: "event_rate", types: ["VTA"] }, measure: "count" as const, window_h: 24, op: ">" as const, value: 1 };
    expect(withKind(c, KINDS[1]!)).toMatchObject({ input: { kind: "rsam" }, measure: "mean" });
    expect(withKind({ ...c, measure: "rate", input: { kind: "rsam" } }, KINDS[0]!)).toMatchObject({ measure: "count" });
  });

  it("checks what the alarm system would refuse", () => {
    expect(ruleProblems(rule(), KINDS, [])).toEqual([]);
    expect(ruleProblems(rule({ id: "Bad id", display_name: " " }), KINDS, []).map((p) => p.key)).toEqual(["name", "id"]);
    expect(ruleProblems(rule(), KINDS, ["r"]).map((p) => p.key)).toEqual(["idTaken"]);
    expect(ruleProblems(rule({ match: "at_least", at_least: 3 }), KINDS, []).map((p) => p.key)).toEqual(["atLeast"]);
    const bad = rule({ conditions: [{ input: { kind: "rsam" }, measure: "count", window_h: 0.1, baseline_h: 1, op: ">", value: Number.NaN }] });
    expect(ruleProblems(bad, KINDS, [])).toEqual([{ key: "station", n: 1 }, { key: "measure", n: 1 }, { key: "window", n: 1 }, { key: "value", n: 1 }]);
    const ratio = rule({ conditions: [{ input: { kind: "tilt" }, measure: "ratio", window_h: 24, baseline_h: 12, op: ">", value: 2 }] });
    expect(ruleProblems(ratio, KINDS, [])).toEqual([{ key: "baseline", n: 1 }]);
  });

  it("leaves out fields that do not apply", () => {
    const r = cleanRule(rule({ match: "all", at_least: 2, conditions: [{ input: { kind: "rsam", station: "XX.ST01", types: ["VTA"] }, measure: "mean", window_h: 6, baseline_h: 24, op: ">", value: 1 }] }), KINDS);
    expect(r.at_least).toBeUndefined();
    expect(r.conditions[0]).toEqual({ input: { kind: "rsam", station: "XX.ST01" }, measure: "mean", window_h: 6, op: ">", value: 1 });
    const dr = (wave: "surface" | "body") => cleanRule(rule({ conditions: [{ input: { kind: "dr", station: "XX.ST01", wave }, measure: "max", window_h: 6, op: ">", value: 1 }] }), KINDS).conditions[0]!.input;
    expect(dr("body")).toEqual({ kind: "dr", station: "XX.ST01", wave: "body" });
    expect(dr("surface")).toEqual({ kind: "dr", station: "XX.ST01" });
    expect(withKind({ input: { kind: "dr", station: "XX.ST01", wave: "body" }, measure: "max", window_h: 6, op: ">", value: 1 }, KINDS[1]!).input).toEqual({ kind: "rsam" });
  });

  it("counts what is needed, places gauges and finds runs", () => {
    expect(needed(rule({ match: "any" }))).toBe(1);
    expect(needed(rule({ match: "at_least", at_least: 2, conditions: [...rule().conditions, ...rule().conditions] }))).toBe(2);
    expect(gaugeFill(10, 10, ">")).toBe(0.5);
    expect(gaugeFill(30, 10, ">")).toBe(1);
    expect(gaugeFill(5, 10, "<")).toBe(0.75);
    expect(gaugeFill(null, 10, ">")).toBe(0);
    expect(runs([false, true, true, false, true])).toEqual([[1, 2], [4, 4]]);
  });
});
