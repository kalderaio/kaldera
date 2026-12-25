import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { setLocale } from "@openkaldera/i18n";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { PicksCard, picksInvalid, type Picks } from "./PicksCard";

afterEach(cleanup);

describe("picks settings", () => {
  it("refuses what the events service would", () => {
    expect(picksInvalid({})).toEqual([]);
    expect(picksInvalid({ stations: ["XX.A", "XX.B", "XX.C"], picks: { retention_days: 30, associator: { enabled: true } } })).toEqual([]);
    expect(picksInvalid({ stations: ["XX.A"], picks: { associator: { enabled: true } } })).toEqual(["picks.associator.min_stations"]);
    expect(
      picksInvalid({
        stations: ["XX.A", "XX.B", "XX.C"],
        location: { max_automatic_origins: 0 },
        picks: { retention_days: 0.5, associator: { enabled: false, min_stations: 3, min_p: 4, p_tolerance_s: 0, s_tolerance_s: 20, grid_km: 50, window_s: 0 } },
      }),
    ).toEqual(["picks.retention_days", "picks.associator.min_p", "picks.associator.p_tolerance_s", "picks.associator.s_tolerance_s", "picks.associator.grid_km", "picks.associator.window_s", "location.max_automatic_origins"]);
  });

  it("edits retention, the associator and the automatic origins kept", () => {
    setLocale("en");
    let last: VolcanoDoc = {};
    function Host() {
      const [d, setD] = useState<VolcanoDoc>({ stations: ["XX.A", "XX.B", "XX.C"], location: { radius_km: 10 } });
      last = d;
      return <PicksCard d={d} set={(f) => setD(f)} disabled={false} />;
    }
    render(<Host />);
    fireEvent.change(screen.getByRole("spinbutton", { name: /Keep picks/ }), { target: { value: "60" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: /Automatic origins per event/ }), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("switch", { name: "Associator" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "P tolerance (s)" }), { target: { value: "0.3" } });
    expect(last.picks as Picks).toEqual({ retention_days: 60, associator: { enabled: true, p_tolerance_s: 0.3 } });
    expect(last.location).toEqual({ radius_km: 10, max_automatic_origins: 5 });
    expect(screen.getByRole("img", { name: /P arrival ± 0.3 s/ })).toBeTruthy();
  });
});
