import { describe, expect, it } from "vitest";
import { formatMeasure, formatWindow, severityOf } from "./format";
import { quakemlUrl, eventQuakemlUrl } from "../api";
import { noteProbabilities } from "../shared/util";

describe("alerts and export helpers", () => {
  it("formats a rule's value in its own unit and its window", () => {
    expect(formatMeasure("count", 18)).toBe("18");
    expect(formatMeasure("energy_j", 5e9)).toMatch(/^5 GJ$/);
    expect(formatMeasure("magnitude_max", 2.34)).toMatch(/^2[.,]3$/);
    expect(formatWindow(3600)).toBe("1 h");
    expect(formatWindow(86_400)).toBe("1 d");
    expect(formatWindow(600)).toBe("10 min");
    expect(severityOf("critical")).toBe("critical");
    expect(severityOf("bogus")).toBe("info");
  });

  it("asks QuakeML for exactly the catalogue's current selection", () => {
    const u = new URL(quakemlUrl({ volcano: "volcano1", start: Date.UTC(2026, 10, 1), end: Date.UTC(2026, 10, 28), types: ["VTA", "VTB"], statuses: ["reviewed"], mode: "manual", limit: 5000 }), "http://x");
    expect(u.pathname).toBe("/api/events/v1/events/quakeml");
    expect(u.searchParams.get("type")).toBe("VTA,VTB");
    expect(u.searchParams.get("status")).toBe("reviewed");
    expect(u.searchParams.get("mode")).toBe("manual");
    expect(u.searchParams.get("start")).toBe("2026-11-01T00:00:00.000Z");
    expect(eventQuakemlUrl("a/b")).toBe("/api/events/v1/events/a%2Fb/quakeml");
  });

  it("reads pick probabilities from a machine-learning picker's note", () => {
    const m = noteProbabilities("PhaseNet (instance): ST01 P 0.97, ST01 S 0.71, STN01 P 1.0; STA/LTA on ST02 (12.3)");
    expect(m.get("ST01|P")).toBe(0.97);
    expect(m.get("ST01|S")).toBe(0.71);
    expect(m.get("STN01|P")).toBe(1);
    expect(m.has("ST02|P")).toBe(false);
  });
});
