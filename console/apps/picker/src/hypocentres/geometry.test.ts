import { describe, expect, it } from "vitest";
import { summitOf } from "../api";
import { statusOf } from "../alerts/Deliveries";
import { clampSplit, SPLIT_MAX, SPLIT_MIN } from "../shared/util";
import { buildInput } from "../picker/useDraft";
import { ageOpacity, depthRange, extent, markerRadius, niceStep, ticks, toKm } from "./geometry";

const summit = { latitude: -7.5407, longitude: 100.4457 };

describe("hypocentre geometry", () => {
  it("places points in kilometres east and north of the summit", () => {
    expect(toKm(summit, summit)).toEqual({ x: 0, y: 0 });
    const north = toKm({ latitude: summit.latitude + 0.01, longitude: summit.longitude }, summit);
    expect(north.x).toBeCloseTo(0, 9);
    expect(north.y).toBeCloseTo(1.106, 2);
    const east = toKm({ latitude: summit.latitude, longitude: summit.longitude + 0.01 }, summit);
    expect(east.x).toBeCloseTo(1.104, 2); // shorter than at the equator by cos(latitude)
    expect(toKm({ latitude: -7.5462, longitude: 100.4368 }, summit).x).toBeLessThan(0); // ST01 is west
  });

  it("chooses a depth axis from above the summit to below the deepest event", () => {
    const [top, bottom] = depthRange([1.2, 3.4, 7.9], 2.93);
    expect(top).toBeLessThanOrEqual(-3.13);
    expect(bottom).toBeGreaterThanOrEqual(8.4);
    expect(depthRange([], 1)[1]).toBeGreaterThanOrEqual(5); // at least 5 km deep
  });

  it("makes round ticks and steps", () => {
    expect(niceStep(10)).toBe(2);
    expect(niceStep(0)).toBe(1);
    expect(ticks(-3, 3, 6)).toEqual([-3, -2, -1, 0, 1, 2, 3]);
  });

  it("sizes by magnitude and fades by age", () => {
    expect(markerRadius(null)).toBe(3);
    expect(markerRadius(2)).toBeGreaterThan(markerRadius(1));
    expect(markerRadius(9)).toBe(14);
    expect(ageOpacity(100, 0, 100)).toBe(1);
    expect(ageOpacity(0, 0, 100)).toBe(0.25);
    expect(extent([], 0, 2)).toEqual([-1, 1]);
  });
});

describe("picker helpers", () => {
  it("keeps the splitter within bounds", () => {
    expect(clampSplit(5)).toBe(SPLIT_MIN);
    expect(clampSplit(95)).toBe(SPLIT_MAX);
    expect(clampSplit(42.345)).toBe(42.3);
  });

  it("builds the save input from a draft, the first P naming the first station", () => {
    const input = buildInput(
      {
        id: null,
        version: null,
        server: null,
        start: Date.parse("2026-11-28T01:00:00Z"),
        end: Date.parse("2026-11-28T01:00:20.555Z"),
        type: "VTB",
        status: "confirmed",
        certainty: "known",
        note: "",
        firstStation: "",
        picks: [
          { id: "b", trackId: "B", sid: "FDSN:XX_ST02_00_H_H_Z", phase: "P", time: Date.parse("2026-11-28T01:00:01Z") },
          { id: "a", trackId: "A", sid: "FDSN:XX_ST01_00_H_H_Z", phase: "P", time: Date.parse("2026-11-28T01:00:00.5Z") },
        ],
      },
      "volcano1",
      [],
    );
    expect(input.first_station).toBe("FDSN:XX_ST01_00_H_H_Z");
    expect(input.duration_s).toBe(20.56);
    expect(input.evaluation_mode).toBe("manual");
    expect(input.picks.every((p) => p.mode === "manual")).toBe(true);
  });

  it("reads delivery states and finds the summit", () => {
    expect(statusOf({ status: "sent" })).toBe("sent");
    expect(statusOf({ status: "retrying" })).toBe("pending");
    const stations = [
      { network: "XX", code: "A", latitude: -7.5, longitude: 100.4, elevation_m: 1000 },
      { network: "XX", code: "B", latitude: -7.6, longitude: 100.5, elevation_m: 2000 },
    ];
    expect(summitOf(null, stations)).toEqual({ latitude: -7.55, longitude: 100.45, elevation_m: 2000 });
    const v = { id: "m", display_name: "M", timezone: "UTC", magnitude: null, location: { summit: { latitude: -7.54, longitude: 100.44, elevation_m: 2930 } } };
    expect(summitOf(v, stations)).toEqual({ latitude: -7.54, longitude: 100.44, elevation_m: 2930 });
  });
});
