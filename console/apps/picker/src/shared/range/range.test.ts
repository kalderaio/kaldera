import { describe, expect, it } from "vitest";
import { binFor, checkCustom, rangeParams, resolveRange, spanDays, zonedDate, zonedMidnight } from "./range";

const PRESETS = [
  { id: "24h", days: 1, label: "range24h" },
  { id: "7d", days: 7, label: "range7d" },
];
const NOW = Date.parse("2026-11-28T07:00:00Z"); // 14:00 WIB

describe("date ranges", () => {
  it("midnight of a date in the zone", () => {
    expect(new Date(zonedMidnight("2026-11-01", "Asia/Jakarta")).toISOString()).toBe("2026-10-31T17:00:00.000Z");
    expect(new Date(zonedMidnight("2026-11-01", "UTC")).toISOString()).toBe("2026-11-01T00:00:00.000Z");
    // A day that changes offset (Europe/Berlin leaves summer time on 25 October 2026).
    expect(new Date(zonedMidnight("2026-10-25", "Europe/Berlin")).toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(zonedMidnight("2026-02-31", "UTC")).toBeNaN();
    expect(zonedDate(Date.parse("2026-11-27T18:00:00Z"), "Asia/Jakarta")).toBe("2026-11-28");
  });

  it("checks a custom span", () => {
    expect(checkCustom("2026-11-01", "2026-11-28", 31, "Asia/Jakarta", NOW)).toBeNull();
    expect(spanDays("2026-11-01", "2026-11-28")).toBe(28);
    expect(checkCustom("", "2026-11-28", 31, "Asia/Jakarta", NOW)).toBe("invalid");
    expect(checkCustom("2026-11-10", "2026-11-01", 31, "Asia/Jakarta", NOW)).toBe("order");
    expect(checkCustom("2026-11-29", "2026-11-30", 31, "Asia/Jakarta", NOW)).toBe("future");
    expect(checkCustom("2026-01-01", "2026-11-28", 31, "Asia/Jakarta", NOW)).toBe("tooLong");
  });

  it("resolves the URL, falling back to the default preset", () => {
    const custom = resolveRange(new URLSearchParams("from=2026-11-01&to=2026-11-02"), PRESETS, "7d", 31, "Asia/Jakarta", NOW);
    expect(custom.kind).toBe("custom");
    expect(new Date(custom.start).toISOString()).toBe("2026-10-31T17:00:00.000Z");
    expect(new Date(custom.end).toISOString()).toBe("2026-11-02T17:00:00.000Z"); // the end of the 2nd, inclusive
    expect(binFor(custom)).toBe("hour");
    const tooLong = resolveRange(new URLSearchParams("from=2025-01-01&to=2026-11-02"), PRESETS, "7d", 31, "Asia/Jakarta", NOW);
    expect(tooLong.kind === "preset" && tooLong.preset.id).toBe("7d");
    const preset = resolveRange(new URLSearchParams("range=24h"), PRESETS, "7d", 31, "Asia/Jakarta", NOW);
    expect(preset.end - preset.start).toBe(86_400_000);
    expect(binFor(preset)).toBe("hour");
  });

  it("writes one kind of range to the URL, and goes back to the first page", () => {
    const p = rangeParams(new URLSearchParams("range=7d&type=VTA&page=3"), { from: "2026-11-01", to: "2026-11-02" });
    expect(p.toString()).toBe("type=VTA&from=2026-11-01&to=2026-11-02");
    expect(rangeParams(p, { preset: "24h" }).toString()).toBe("type=VTA&range=24h");
  });
});
