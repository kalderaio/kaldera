import { describe, expect, it } from "vitest";
import type { Volcano } from "../../../api";
import { detectorOf, fiSourceOf, mainsOf, workbenchRange } from "./WorkbenchPanel";

describe("workbench panel", () => {
  it("analyses an event with room for a noise window, or the selected window as it is", () => {
    const at = Date.UTC(2026, 11, 1);
    expect(workbenchRange({ start: at, end: at + 10_000, at, event: true })).toEqual({ start: at - 20_000, end: at + 20_000, signal: [at, at + 10_000] });
    expect(workbenchRange({ start: at, end: at + 300_000, at: at + 150_000, event: false })).toEqual({ start: at, end: at + 300_000, signal: null });
  });

  it("takes the FI bands from the volcano's spectral settings and says when they are missing", () => {
    const v = { id: "v1", display_name: "Sample", timezone: "UTC" } as Volcano;
    expect(fiSourceOf(null)).toEqual({ kind: "none" });
    expect(fiSourceOf(v)).toEqual({ kind: "unset", volcano: "Sample" });
    expect(fiSourceOf({ ...v, spectral: { fi: { lower: [0.5, 2], upper: [5, 15] } } })).toEqual({ kind: "bands", bands: { lower: [0.5, 2], upper: [5, 15] }, volcano: "Sample" });
  });

  it("takes the detector's STA/LTA settings and the mains frequency from the volcano", () => {
    const v = { id: "v1", display_name: "Sample", timezone: "UTC" } as Volcano;
    expect(detectorOf(v)).toBeNull();
    expect(mainsOf(v)).toBeNull();
    expect(detectorOf({ ...v, detector: { band_hz: [2, 10], sta_s: 0.5, lta_s: 20, trigger_on: 4, trigger_off: 1 } })).toEqual({ band: [2, 10], staS: 0.5, ltaS: 20, triggerOn: 4, triggerOff: 1 });
    expect(detectorOf({ ...v, detector: { sta_s: 2 } })).toMatchObject({ staS: 2, ltaS: 30, band: [1, 15] });
    expect(mainsOf({ ...v, waveforms: { mains_hz: 50 } })).toBe(50);
  });
});
