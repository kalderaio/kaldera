import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { BatteryGlyph, MassPositionBars, batteryLevel } from "./Soh";

describe("state-of-health visuals", () => {
  it("fills the battery from 11 V (empty) to 13 V (full), clamped", () => {
    expect([10.5, 11, 12, 13, 14].map((v) => batteryLevel(v))).toEqual([0, 0, 0.5, 1, 1]);
  });
  it("names the battery and each mass position in words", () => {
    render(
      <>
        <BatteryGlyph volts={11.34} state="stopped" />
        <MassPositionBars warnPct={50} items={[{ component: "Z", pct: 62, state: "late" }, { component: "N", pct: -3, state: "ok" }]} />
        <MassPositionBars items={[{ component: "E", pct: 70, state: null }]} />
      </>,
    );
    expect(screen.getByRole("img", { name: "Battery 11.3 V, Fault" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Z mass position +62%, Warning" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "N mass position -3%, OK" })).toBeTruthy();
    // Without QC's limit, a position is shown but not judged.
    expect(screen.getByRole("img", { name: "E mass position +70%" })).toBeTruthy();
  });
});
