import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { setLocale } from "@openkaldera/i18n";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { AslCard, aslInvalid, aslSettingsMessages, gridSide, type Asl } from "./AslCard";

afterEach(cleanup);

describe("ASL settings", () => {
  it("counts grid nodes as the service does and refuses what the events service would", () => {
    expect(gridSide(6, 120)).toBe(101);
    expect(aslInvalid(undefined)).toEqual([]);
    expect(aslInvalid({ enabled: true })).toEqual([]);
    expect(aslInvalid({ enabled: true, grid: { half_width_km: 50, spacing_m: 100 } })).toEqual(["asl.grid"]);
    expect(aslInvalid({ enabled: true, band_hz: [10, 5], q: 2, speed_km_s: 9, min_stations: 2, window_s: 5, site_factors: { "XX.A": 30 }, dr: { alarm_minutes: 0 } })).toEqual([
      "asl.band_hz",
      "asl.window",
      "asl.q",
      "asl.speed_km_s",
      "asl.min_stations",
      "asl.site_factors",
      "asl.dr",
    ]);
  });

  it("has the same keys in English and Indonesian", () => {
    expect(Object.keys(aslSettingsMessages.id).sort()).toEqual(Object.keys(aslSettingsMessages.en).sort());
  });

  it("drops a station's site factor when the station is left out", () => {
    setLocale("en");
    let last: VolcanoDoc = {};
    function Host() {
      const [d, setD] = useState<VolcanoDoc>({ stations: ["XX.A", "XX.B", "XX.C"], location: { summit: { lat: -7.5, lon: 100.4 } }, asl: { enabled: true, site_factors: { "XX.A": 1.5, "XX.B": 0.8 } } });
      last = d;
      return <AslCard d={d} set={(f) => setD(f)} disabled={false} />;
    }
    render(
      <MemoryRouter>
        <Host />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Stations: XX.A, XX.B, XX.C/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "XX.B" }));
    expect((last.asl as Asl).stations).toEqual(["XX.A", "XX.C"]);
    expect((last.asl as Asl).site_factors).toEqual({ "XX.A": 1.5 });
    expect(screen.getByRole("img", { name: /101 by 101 nodes/ })).toBeTruthy();
  });
});
