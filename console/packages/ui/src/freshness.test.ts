import { describe, expect, it } from "vitest";
import { setLocale } from "@openkaldera/i18n";
import { ageSeconds, ageText, classify, countStates, gatewayStreamFreshness, shortDuration, THRESHOLDS, worst } from "./freshness";
import { sparkPath } from "./visual/Sparkline";

describe("freshness", () => {
  it("measures age from the newest data, clamping clock skew to zero", () => {
    const now = Date.parse("2026-11-28T00:00:10Z");
    expect(ageSeconds("2026-11-28T00:00:07Z", now)).toBe(3);
    expect(ageSeconds("2026-11-28T00:00:12Z", now)).toBe(0); // in the future: skew
    expect(ageSeconds(null, now)).toBeNull();
    expect(ageSeconds("not a time", now)).toBeNull();
  });
  it("classifies at the shared thresholds (late after, not at, the limit)", () => {
    const th = THRESHOLDS.stream;
    expect(classify("stream", th.late)).toBe("ok");
    expect(classify("stream", th.late + 0.1)).toBe("late");
    expect(classify("stream", th.stopped + 0.1)).toBe("stopped");
    expect(classify("stream", null)).toBe("unknown");
  });
  it("treats a gateway stream as stale after 30 s without an arrival or above 60 s latency, and ignores negative latency", () => {
    expect(gatewayStreamFreshness(1, -0.8)).toBe("ok");
    expect(gatewayStreamFreshness(12, 0.5)).toBe("late");
    expect(gatewayStreamFreshness(31, 0.5)).toBe("stopped");
    expect(gatewayStreamFreshness(1, 20)).toBe("late");
    expect(gatewayStreamFreshness(1, 61)).toBe("stopped");
    expect(gatewayStreamFreshness(null, 0)).toBe("unknown");
  });
  it("orders states by urgency, and an empty set is unknown, never ok", () => {
    expect(worst(["ok", "late", "ok"])).toBe("late");
    expect(worst(["ok", "unknown"])).toBe("unknown");
    expect(worst(["late", "stopped"])).toBe("stopped");
    expect(worst([])).toBe("unknown");
    expect(countStates(["ok", "ok", "stopped"])).toEqual({ ok: 2, late: 0, stopped: 1, unknown: 0 });
  });
  it("uses the same words everywhere, with sub-second as <1 s", () => {
    setLocale("en");
    expect(shortDuration(0.4)).toBe("<1 s");
    expect(ageText(0.2, "ok")).toBe("<1 s behind");
    expect(ageText(45, "late")).toBe("45 secs behind");
    expect(ageText(720, "stopped")).toBe("stopped 12 mins ago");
    expect(ageText(null, "unknown")).toBe("no data");
    setLocale("id");
    expect(ageText(720, "stopped")).toBe("berhenti 12 mnt lalu");
    setLocale("en");
  });
});

describe("sparkPath", () => {
  it("breaks the line on null and scales to the box", () => {
    const p = sparkPath([1, 2, null, 4], 100, 20, 0)!;
    expect(p.d.match(/M/g)).toHaveLength(2);
    expect([p.min, p.max]).toEqual([1, 4]);
    expect(sparkPath([null, null], 100, 20)).toBeNull();
  });
});
