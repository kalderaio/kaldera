import { describe, expect, it } from "vitest";
import { EVENT_REFERENCE } from "../content/eventTypes";
import { envelope, pathOf, schematic } from "./signal";

describe("event schematics", () => {
  it("are deterministic and normalised", () => {
    const vt = EVENT_REFERENCE.find((r) => r.code === "VTA")!;
    const a = schematic(vt.code, vt.signature);
    expect(a).toEqual(schematic(vt.code, vt.signature));
    expect(Math.max(...a.map(Math.abs))).toBeCloseTo(1, 6);
  });

  it("an impulsive event is quiet before its onset and loud right after; an emergent one rises slowly", () => {
    const vt = { onset: "impulsive" as const, seconds: 20, band: [5, 15] as [number, number] };
    expect(envelope(vt, 1)).toBe(0);
    expect(envelope(vt, 2.6)).toBeGreaterThan(0.8);
    const lf = { onset: "emergent" as const, seconds: 20, band: [1, 4] as [number, number] };
    expect(envelope(lf, 2.6)).toBeLessThan(0.2);
  });

  it("a VT's S arrival is larger than its P", () => {
    const sig = EVENT_REFERENCE.find((r) => r.code === "VTA")!.signature;
    const t0 = sig.seconds * 0.12;
    expect(envelope(sig, t0 + sig.s! + 0.2)).toBeGreaterThan(envelope(sig, t0 + 0.2));
  });

  it("every reference type draws a path", () => {
    for (const r of EVENT_REFERENCE) expect(pathOf(schematic(r.code, r.signature, 50), 200, 40)).toMatch(/^M0\.0 /);
  });
});
