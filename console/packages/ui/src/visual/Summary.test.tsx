import { setZoneContext } from "@openkaldera/i18n";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DailyBars, ProportionBar, dailyCounts, tally } from "./Summary";

describe("summary visuals", () => {
  it("counts per day of the display zone with every day present, ignoring times outside the window", () => {
    const now = Date.UTC(2026, 10, 28, 15, 0);
    const at = (d: number, h: number) => Date.UTC(2026, 10, d, h, 0);
    const c = dailyCounts([at(28, 9), at(28, 14), at(26, 1), at(10, 1), at(29, 1), "nope"], 3, now);
    expect(c.map((x) => [x.day, x.count])).toEqual([
      ["2026-11-26", 1],
      ["2026-11-27", 0],
      ["2026-11-28", 2],
    ]);
    setZoneContext({ volcano: "Asia/Kolkata" });
    const late = dailyCounts([at(27, 19)], 2, now);
    setZoneContext({ volcano: null });
    expect(late.map((x) => [x.day, x.count, new Date(x.start).toISOString()])).toEqual([
      ["2026-11-27", 0, "2026-11-26T18:30:00.000Z"],
      ["2026-11-28", 1, "2026-11-27T18:30:00.000Z"],
    ]);
  });
  it("tallies largest first", () => {
    expect(tally(["a", "b", "a", "c", "b", "a"], (x) => x)).toEqual([{ key: "a", count: 3 }, { key: "b", count: 2 }, { key: "c", count: 1 }]);
  });
  it("names the bar and the activity in words", () => {
    const now = Date.UTC(2026, 10, 28, 15, 0);
    render(
      <>
        <ProportionBar label="Assets by lifecycle" items={[{ key: "i", label: "Installed", count: 6, tone: "ok" }, { key: "s", label: "In stock", count: 2, tone: "info" }, { key: "r", label: "In repair", count: 0, tone: "bad" }]} />
        <DailyBars label="Changes" days={dailyCounts([now - 3600_000, now - 7200_000], 14, now)} />
        <DailyBars label="Sign-ins" days={dailyCounts([], 14, now)} />
      </>,
    );
    expect(screen.getByRole("img", { name: "Assets by lifecycle: 8 in all: Installed 6 (75%), In stock 2 (25%)." })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Changes: 2 events over the last 14 days; busiest .+ with 2\.$/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Sign-ins: nothing in the last 14 days." })).toBeTruthy();
  });
});
