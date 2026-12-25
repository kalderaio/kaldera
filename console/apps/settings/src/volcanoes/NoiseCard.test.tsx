import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { setLocale } from "@openkaldera/i18n";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { NoiseCard, noiseInvalid, type Noise } from "./NoiseCard";

afterEach(cleanup);

const ST = ["XX.A", "XX.B", "XX.C"];

describe("noise settings", () => {
  it("refuses what the events service would", () => {
    expect(noiseInvalid(undefined, ST)).toEqual([]);
    expect(noiseInvalid({ enabled: false }, ST)).toEqual([]);
    expect(noiseInvalid({ enabled: true }, ST)).toEqual(["noise.pairs"]);
    expect(noiseInvalid({ enabled: true, pairs: ["XX.A-XX.Z"] }, ST)).toEqual(["noise.pairs"]);
    expect(
      noiseInvalid({ enabled: true, pairs: ["XX.A"], channel: "HZ", band_hz: [0.01, 2], max_lag_s: 20, coda_s: [5, 25], stack_days: 0, reference_days: 400, max_stretch: 0.5, lookback_days: 0 }, ST),
    ).toEqual(["noise.channel", "noise.band_hz", "noise.coda_s", "noise.stack_days", "noise.reference_days", "noise.max_stretch", "noise.lookback_days"]);
  });

  it("adds a cross pair and an autocorrelation, drawn on the network", () => {
    setLocale("en");
    let last: VolcanoDoc = {};
    function Host() {
      const [d, setD] = useState<VolcanoDoc>({ stations: ST, noise: { enabled: true, pairs: [] } });
      last = d;
      return <NoiseCard d={d} set={(f) => setD(f)} disabled={false} />;
    }
    render(
      <MemoryRouter>
        <Host />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Station" }), { target: { value: "XX.B" } });
    fireEvent.change(screen.getByRole("combobox", { name: "With" }), { target: { value: "XX.A" } });
    fireEvent.click(screen.getByRole("button", { name: "Add pair" }));
    fireEvent.change(screen.getByRole("combobox", { name: "With" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Add pair" }));
    expect((last.noise as Noise).pairs).toEqual(["XX.A-XX.B", "XX.B"]);
    expect(screen.getByRole("img", { name: /as loops: XX\.A-XX\.B, XX\.B$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove XX.B" }));
    expect((last.noise as Noise).pairs).toEqual(["XX.A-XX.B"]);
    fireEvent.change(screen.getByRole("spinbutton", { name: "Lag (± s)" }), { target: { value: "40" } });
    expect((last.noise as Noise).max_lag_s).toBe(40);
  });
});
