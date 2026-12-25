import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { locationModelNames, MomentTensorCard, momentTensorInvalid, type MomentTensor } from "./MomentTensorCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOC: VolcanoDoc = {
  stations: ["XX.A", "XX.B", "XX.C"],
  location: { summit: { lat: -7.5, lon: 100.4 }, vp_km_s: 3, model: { name: "volcano1", layers: [{ top_km: -3, vp_km_s: 2.5 }] }, models: [{ name: "faster", layers: [{ top_km: -3, vp_km_s: 3.5 }] }] },
};

const XML = `<?xml version="1.0"?><FDSNStationXML><Network code="XX">
<Station code="A"><Latitude>-7.52</Latitude><Longitude>100.42</Longitude><Elevation>1200</Elevation></Station>
<Station code="B"><Latitude>-7.45</Latitude><Longitude>100.38</Longitude><Elevation>900</Elevation></Station>
<Station code="C"><Latitude>-8.5</Latitude><Longitude>100.4</Longitude><Elevation>10</Elevation></Station>
</Network></FDSNStationXML>`;

describe("moment tensor settings", () => {
  it("lists the location's models and refuses what the events service would", () => {
    expect(locationModelNames(DOC)).toEqual(["volcano1", "faster", "homogeneous"]);
    expect(momentTensorInvalid(undefined, DOC)).toEqual([]);
    expect(momentTensorInvalid({ enabled: true }, DOC)).toEqual([]);
    expect(momentTensorInvalid({ enabled: false, model: "faster", stations: ["XX.A"] }, DOC)).toEqual([]);
    expect(
      momentTensorInvalid({ enabled: true, stations: ["XX.A", "XX.Z"], channels: "H", band_hz: [0.5, 0.1], model: "nope", min_stations: 0, max_distance_km: 0, max_time_shift_s: 12, window_s: 4, auto_min_magnitude: 12 }, DOC),
    ).toEqual([
      "moment_tensor.auto_min_magnitude",
      "moment_tensor.stations",
      "moment_tensor.channels",
      "moment_tensor.band_hz",
      "moment_tensor.model",
      "moment_tensor.min_stations",
      "moment_tensor.max_distance_km",
      "moment_tensor.max_time_shift_s",
      "moment_tensor.window_s",
    ]);
    expect(momentTensorInvalid({ enabled: true, stations: ["XX.A"], min_stations: 2 }, DOC)).toEqual(["moment_tensor.stations"]);
  });

  it("picks stations, a model and the inversion, and draws the stations against the largest distance", async () => {
    setLocale("en");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(XML, { status: 200 })));
    let last: VolcanoDoc = {};
    function Host() {
      const [d, setD] = useState<VolcanoDoc>(DOC);
      last = d;
      return <MomentTensorCard d={d} set={(f) => setD(f)} disabled={false} />;
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Host />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("switch", { name: "Automatic inversions" }));
    fireEvent.click(screen.getByRole("button", { name: /^Stations/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "XX.B" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Velocity model" }), { target: { value: "faster" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Inversion" }), { target: { value: "double_couple" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Band to" }), { target: { value: "0.8" } });
    const mt = last.moment_tensor as MomentTensor;
    expect(mt).toMatchObject({ enabled: true, stations: ["XX.B"], model: "faster", inversion_type: "double_couple", band_hz: [0.05, 0.8] });
    expect(await screen.findByRole("img", { name: /50 km as a ring; 1 in use inside it/ })).toBeTruthy();
  });
});
