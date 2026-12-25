import { describe, expect, it } from "vitest";
import { chipParts, filterLabel, toPageContext } from "./context";

const words = { event: (v: string) => `event ${v}`, channels: (n: number) => `${n} ch`, stations: (n: number) => `${n} sta`, window: "window" };

describe("page context", () => {
  it("adds the app and route, drops the chip's names and caps the channels", () => {
    const ctx = toPageContext({ app: "picker", appName: "Picker", route: "/picker" }, { volcano: "volcano1", channels: Array.from({ length: 30 }, (_, i) => `C${i}`), display: { volcano: "Volcano 1" } });
    expect(ctx).toMatchObject({ app: "picker", route: "/picker", volcano: "volcano1" });
    expect(ctx).not.toHaveProperty("display");
    expect(ctx!.channels).toHaveLength(24);
    expect(toPageContext(null, { volcano: "volcano1" })).toBeUndefined();
  });

  it("names what is shared in the chip", () => {
    expect(chipParts("RSAM", null, words)).toEqual(["RSAM"]);
    expect(chipParts("RSAM", { selection: { start: "a", end: "b" }, channels: ["x"] }, words)).toEqual(["RSAM", "window", "1 ch"]);
    expect(chipParts("RSAM", { selection: { start: "a", end: "b" }, stations: ["ST01"] }, words)).toEqual(["RSAM", "window", "1 sta"]);
    expect(filterLabel({ kind: "highpass", low_hz: 1 })).toBe("> 1 Hz");
    expect(filterLabel({ kind: "lowpass", high_hz: 0.5 })).toBe("< 0.5 Hz");
  });
});
