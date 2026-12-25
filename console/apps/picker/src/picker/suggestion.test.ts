import { describe, expect, it } from "vitest";
import { eventSchema, type Classification } from "../api";
import { allFeatures, keyFeatures, orderedMagnitudes, suggestionDiffers, suggestionState } from "./suggestion";

const c = (suggested_type: string, features: Record<string, number> = {}): Classification => ({
  suggested_type,
  confidence: 0.8,
  probabilities: {},
  signal_class: "",
  features,
  method: "rules",
  model: "",
  based_on_version: 1,
  at: null,
});

const event = (over: Record<string, unknown> = {}) =>
  eventSchema.parse({
    id: "e1", volcano: "v", time: "2026-11-28T00:00:00Z", duration_s: 10, type: "TA", evaluation_mode: "manual", evaluation_status: "confirmed",
    created_at: "2026-11-28T00:00:00Z", updated_at: "2026-11-28T00:00:00Z", version: 1, ...over,
  });

describe("suggestionState", () => {
  it("is none without a classification", () => {
    expect(suggestionState("TA", null)).toBe("none");
    expect(suggestionState("TA", c(""))).toBe("none");
  });
  it("offers a different type, and any type for an untyped or automatic event", () => {
    expect(suggestionState("TA", c("TB"))).toBe("differs");
    expect(suggestionState("AUTO", c("TB"))).toBe("differs");
    expect(suggestionState("", c("TB"))).toBe("differs");
  });
  it("is a quiet match when the type is the suggestion", () => {
    expect(suggestionState("TB", c("TB"))).toBe("matches");
  });
  it("filters the list on saved events", () => {
    expect(suggestionDiffers(event({ type: "TA", classification: c("TB") }))).toBe(true);
    expect(suggestionDiffers(event({ type: "TB", classification: c("TB") }))).toBe(false);
    expect(suggestionDiffers(event())).toBe(false);
  });
});

describe("features", () => {
  const f = { kurtosis: 8.2, decay: 0.4, frequency_index: -0.6, duration_s: 22, peak_frequency_hz: 2.4, rise_time_s: 1.2, custom_ratio: 3, stations: 4 };
  it("shows FI, peak frequency, duration and onset sharpness first", () => {
    expect(keyFeatures(f).map((x) => x.kind)).toEqual(["fi", "peak", "duration", "kurtosis"]);
  });
  it("falls back to rise time for the onset and fills with other known measures", () => {
    expect(keyFeatures({ rise_time_s: 1, stations: 3, frequency_index: 0.2 }).map((x) => x.name)).toEqual(["frequency_index", "rise_time_s", "stations"]);
  });
  it("lists every measure, known ones first and unknown ones by name, without non-finite values", () => {
    const all = allFeatures({ ...f, zeta: 1, alpha: Number.NaN });
    expect(all.map((x) => x.name)).toEqual(["frequency_index", "peak_frequency_hz", "duration_s", "kurtosis", "rise_time_s", "decay", "stations", "custom_ratio", "zeta"]);
  });
});

describe("orderedMagnitudes", () => {
  it("puts the preferred magnitude first and marks it, then follows the volcano's order", () => {
    const e = event({
      magnitude: 1.6, magnitude_type: "Md",
      magnitudes: [
        { type: "ML", value: 1.2, method: "ml", station_count: 3, uncertainty: 0.1 },
        { type: "Mw", value: 1.4, method: "mw", station_count: 2, uncertainty: null },
        { type: "Md", value: 1.6, method: "md", station_count: 4, uncertainty: 0.2 },
      ],
    });
    expect(orderedMagnitudes(e, ["ML", "Md"]).map((m) => [m.type, m.preferred])).toEqual([["Md", true], ["ML", false], ["Mw", false]]);
  });
  it("keeps an older event's single magnitude", () => {
    const list = orderedMagnitudes(event({ magnitude: 1.1, magnitude_type: "ML" }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ type: "ML", value: 1.1, preferred: true });
  });
  it("has no preferred magnitude when none is set", () => {
    expect(orderedMagnitudes(event({ magnitudes: [{ type: "Md", value: 1 }] })).map((m) => m.preferred)).toEqual([false]);
  });
});

describe("event schema", () => {
  it("parses responses without the new fields", () => {
    const e = event();
    expect(e.classification).toBeNull();
    expect(e.magnitudes).toEqual([]);
  });
});
