import { describe, expect, it } from "vitest";
import { checkPeriod, defaultPeriod, lastDate, zonedDate, zonedMidnight } from "./period";

const TZ = "Asia/Jakarta";
const at = (iso: string) => Date.parse(iso);

describe("report periods", () => {
  it("defaults: yesterday's daily until 08:00 local, today's after; the week ending yesterday", () => {
    expect(defaultPeriod("daily", TZ, at("2026-11-28T00:30:00Z"))).toEqual({ from: "2026-11-27", to: "2026-11-27" }); // 07:30 WIB
    expect(defaultPeriod("daily", TZ, at("2026-11-28T02:00:00Z"))).toEqual({ from: "2026-11-28", to: "2026-11-28" }); // 09:00 WIB
    expect(defaultPeriod("weekly", TZ, at("2026-11-28T02:00:00Z"))).toEqual({ from: "2026-11-21", to: "2026-11-27" });
  });

  it("checks a period against its kind", () => {
    const now = at("2026-11-28T02:00:00Z");
    expect(checkPeriod("daily", "2026-11-27", "2026-11-27", TZ, now)).toBeNull();
    expect(checkPeriod("weekly", "2026-11-21", "2026-11-27", TZ, now)).toBeNull();
    expect(checkPeriod("weekly", "2026-11-22", "2026-11-27", TZ, now)).toBe("weekLength");
    expect(checkPeriod("special", "2026-10-01", "2026-11-27", TZ, now)).toBe("tooLong");
    expect(checkPeriod("special", "2026-11-27", "2026-11-20", TZ, now)).toBe("order");
    expect(checkPeriod("daily", "2026-11-29", "2026-11-29", TZ, now)).toBe("future");
    expect(checkPeriod("daily", "2026-02-31", "2026-02-31", TZ, now)).toBe("invalid");
  });

  it("converts between instants and dates in the zone", () => {
    expect(new Date(zonedMidnight("2026-11-28", TZ)).toISOString()).toBe("2026-11-27T17:00:00.000Z");
    expect(zonedDate(at("2026-11-27T17:00:00Z"), TZ)).toBe("2026-11-28");
    // A period [start, end) ends on the day before its end instant.
    expect(lastDate("2026-11-28T17:00:00Z", TZ)).toBe("2026-11-28");
  });
});
