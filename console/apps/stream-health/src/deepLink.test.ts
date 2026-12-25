import { describe, expect, it } from "vitest";
import { linkedSid, linkedWindow, MAX_WINDOW_MS } from "./deepLink";

const SIDS = ["FDSN:XX_S01_00_H_H_Z", "FDSN:XX_S02_00_H_H_Z"];

describe("stream health deep links", () => {
  it("finds the linked stream, with or without the FDSN prefix", () => {
    expect(linkedSid(SIDS, "FDSN:XX_S02_00_H_H_Z")).toBe("FDSN:XX_S02_00_H_H_Z");
    expect(linkedSid(SIDS, "XX_S01_00_H_H_Z")).toBe("FDSN:XX_S01_00_H_H_Z");
    expect(linkedSid(SIDS, "FDSN:XX_S09_00_H_H_Z")).toBeNull();
    expect(linkedSid(SIDS, null)).toBeNull();
  });

  it("reads a window, ignores bad or reversed ones, and cuts long ones", () => {
    const w = (q: string) => linkedWindow(new URLSearchParams(q));
    expect(w("start=2026-11-01T00:00:00Z&end=2026-11-01T09:00:00%2B07:00")).toEqual({ start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-01T02:00:00Z") });
    expect(w("start=2026-11-01T00:00:00Z&end=2026-11-01T06:00:00%2B07:00")).toBeNull();
    expect(w("start=noon&end=2026-11-01T00:00:00Z")).toBeNull();
    expect(w("")).toBeNull();
    expect(w("start=2026-01-01T00:00:00Z&end=2026-11-01T00:00:00Z")).toEqual({ start: new Date(Date.parse("2026-11-01T00:00:00Z") - MAX_WINDOW_MS), end: new Date("2026-11-01T00:00:00Z") });
  });
});
