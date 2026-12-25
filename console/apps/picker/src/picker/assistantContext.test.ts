import { describe, expect, it } from "vitest";
import { assistantFilter, pickerContext } from "./assistantContext";

describe("picker assistant context", () => {
  it("reads the seismogram filter", () => {
    expect(assistantFilter("bp:1:15")).toEqual({ kind: "bandpass", low_hz: 1, high_hz: 15 });
    expect(assistantFilter("hp:1")).toEqual({ kind: "highpass", low_hz: 1 });
    expect(assistantFilter("lp:1")).toEqual({ kind: "lowpass", high_hz: 1 });
    expect(assistantFilter(null)).toBeUndefined();
    expect(assistantFilter("")).toBeUndefined();
  });

  it("publishes the volcano, event, window, channels and filter, and nothing without a volcano", () => {
    const ctx = pickerContext({
      volcano: { id: "volcano1", display_name: "Volcano 1" },
      catalogue: "main",
      event: "ev1",
      eventLabel: "02:14:07",
      window: { start: Date.UTC(2026, 11, 20, 2, 13), end: Date.UTC(2026, 11, 20, 2, 16) },
      channels: ["A", "B"],
      filter: "bp:1:10",
      spectrogram: true,
    });
    expect(ctx).toEqual({
      volcano: "volcano1",
      catalogue: "main",
      event: "ev1",
      selection: { start: "2026-12-20T02:13:00.000Z", end: "2026-12-20T02:16:00.000Z" },
      channels: ["A", "B"],
      filter: { kind: "bandpass", low_hz: 1, high_hz: 10 },
      view: { spectrogram: true },
      display: { volcano: "Volcano 1", event: "02:14:07" },
    });
    expect(pickerContext({ volcano: null, catalogue: "main", event: null, window: null, channels: [], filter: null, spectrogram: false })).toBeNull();
  });
});
