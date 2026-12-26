import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { defineMessages, formatDateTime, formatDay, formatInZone, useT } from "./index";
import { browserZone, dayEnd, dayStart, displayZone, inputZone, setZoneChoice, setZoneContext, useDisplayZone, useInputZone, wallInstant, wallTime, zoneLabel, zoneName, zoneOf, zoneTicks } from "./zone";

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

afterEach(() => {
  cleanup();
  setZoneChoice("volcano");
  setZoneContext({ volcano: null, office: "UTC" });
  localStorage.clear();
});

describe("the chosen zone", () => {
  it("starts as the volcano's, falling back to the office's", () => {
    expect(displayZone()).toBe("UTC");
    setZoneContext({ office: "Asia/Jakarta" });
    expect(displayZone()).toBe("Asia/Jakarta");
    setZoneContext({ volcano: "Asia/Makassar" });
    expect(displayZone()).toBe("Asia/Makassar");
    expect(displayZone("Asia/Jayapura")).toBe("Asia/Jayapura");
    setZoneContext({ volcano: "Nowhere/City" });
    expect(displayZone()).toBe("Asia/Jakarta");
  });

  it("is remembered, and wins over a record's own zone", () => {
    setZoneChoice("utc");
    expect(localStorage.getItem("kal.timezone")).toBe("utc");
    expect(displayZone("Asia/Jakarta")).toBe("UTC");
    setZoneChoice("browser");
    expect(displayZone("Asia/Jakarta")).toBe(browserZone());
    expect(zoneOf("volcano", "Asia/Jakarta")).toBe("Asia/Jakarta");
  });

  it("changes what is on screen at once, but not a form's typed times", () => {
    const m = defineMessages("zone-test", { en: { at: "At {when}" }, id: { at: "Pada {when}" } });
    const Line = () => {
      const t = useT(m);
      return <p>{t("at", { when: formatDateTime("2026-12-05T20:30:00Z", { hour: "2-digit", minute: "2-digit" }) })}</p>;
    };
    const Zone = () => <output>{useDisplayZone()}</output>;
    const Form = () => <b>{useInputZone().show("2026-12-05T20:30:00Z")}</b>;
    render(<><Line /><Zone /><Form /></>);
    expect(screen.getByText("At 20:30")).toBeTruthy();
    act(() => setZoneContext({ volcano: "Asia/Jakarta" }));
    expect(screen.getByText("At 03:30")).toBeTruthy();
    expect(screen.getByText("Asia/Jakarta")).toBeTruthy();
    expect(screen.getByText("2026-12-05T20:30")).toBeTruthy();
    act(() => setZoneChoice("utc"));
    expect(screen.getByText("At 20:30")).toBeTruthy();
  });
});

describe("formatting", () => {
  it("names the zone when no format is asked for", () => {
    setZoneContext({ volcano: "Asia/Jakarta" });
    expect(formatDateTime("2026-12-05T20:30:00Z")).toMatch(/6 Dec 2026.*03:30:00 WIB$/);
    expect(formatInZone("2026-12-05T20:30:00Z", { timeStyle: "short", timeZone: "UTC" })).toBe("20:30 UTC");
  });

  it("never moves a calendar day", () => {
    for (const volcano of ["America/Anchorage", "Asia/Jakarta", "Pacific/Kiritimati"]) {
      setZoneContext({ volcano });
      expect(formatDay("2026-12-05")).toBe("5 Dec 2026");
      expect(formatDateTime("2026-12-05", { day: "numeric", month: "short" })).toBe("5 Dec");
    }
  });

  it("labels offsets, and names a zone whose offset changes", () => {
    expect([zoneLabel("Asia/Jakarta"), zoneLabel("UTC"), zoneLabel("Asia/Kolkata"), zoneLabel("Pacific/Marquesas")]).toEqual(["WIB", "UTC", "UTC+05:30", "UTC-09:30"]);
    expect(zoneLabel("America/Anchorage", Date.UTC(2026, 6, 1))).toBe("UTC-08:00");
    expect(zoneLabel("America/Anchorage", Date.UTC(2026, 0, 1))).toBe("UTC-09:00");
    expect(zoneName("Asia/Kolkata")).toBe("UTC+05:30");
    expect(zoneName("America/Anchorage")).toBe("America/Anchorage");
  });
});

describe("wall clocks", () => {
  it.each(["UTC", "Asia/Jakarta", "Asia/Kolkata", "Asia/Kathmandu", "America/Anchorage", "Australia/Lord_Howe"])("a time shown in %s reads back as the same moment", (zone) => {
    const z = inputZone(zone);
    for (let t = Date.UTC(2026, 0, 1, 0, 7); t < Date.UTC(2027, 0, 1); t += 37 * HOUR) expect(iso(z.read(z.show(t)))).toBe(iso(t));
  });

  it("crosses the day", () => {
    expect(wallTime(Date.parse("2026-12-05T20:30:00Z"), "Asia/Jakarta")).toBe("2026-12-06T03:30:00.000");
    expect(iso(wallInstant("2026-12-06", "Asia/Jakarta"))).toBe("2026-12-05T17:00:00.000Z");
  });

  it("takes the first pass of a repeated hour and carries a skipped one over", () => {
    expect(iso(wallInstant("2026-11-01T01:30", "America/Anchorage"))).toBe("2026-11-01T09:30:00.000Z");
    expect(iso(wallInstant("2026-03-08T02:30", "America/Anchorage"))).toBe("2026-03-08T11:30:00.000Z");
  });

  it("refuses what is not a time", () => {
    const z = inputZone("Asia/Jakarta");
    expect([z.iso(""), z.iso("soon"), z.show(null), z.show("soon")]).toEqual(["", "", "", ""]);
    expect(z.label("Start")).toBe("Start (WIB)");
  });
});

describe("days", () => {
  it("are 23 and 25 hours long when the clock changes", () => {
    const spring = wallInstant("2026-03-08", "America/Anchorage");
    const autumn = wallInstant("2026-11-01", "America/Anchorage");
    expect((dayStart(spring, 1, "America/Anchorage") - spring) / HOUR).toBe(23);
    expect((dayStart(autumn, 1, "America/Anchorage") - autumn) / HOUR).toBe(25);
    expect(dayEnd("2026-11-01", "America/Anchorage")).toBe("2026-11-02T08:59:59.000Z");
    expect([dayEnd(""), dayEnd("2026-13-01")]).toEqual([null, null]);
  });

  it("put ticks on the zone's own hours and midnights", () => {
    const from = Date.parse("2026-12-05T00:00:00Z");
    expect(zoneTicks(from, from + 24 * HOUR, 24 * HOUR, "Asia/Kolkata").map(iso)).toEqual(["2026-12-05T18:30:00.000Z"]);
    expect(zoneTicks(from, from + 2 * HOUR, HOUR, "Asia/Kolkata").map(iso)).toEqual(["2026-12-05T00:30:00.000Z", "2026-12-05T01:30:00.000Z"]);
    const midnights = zoneTicks(Date.parse("2026-10-31T00:00:00Z"), Date.parse("2026-11-03T12:00:00Z"), 24 * HOUR, "America/Anchorage");
    expect(midnights.map((t) => wallTime(t, "America/Anchorage").slice(11, 16))).toEqual(["00:00", "00:00", "00:00", "00:00"]);
  });
});
