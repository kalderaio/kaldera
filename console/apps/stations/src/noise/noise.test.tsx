import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken, type NoiseChannel } from "@openkaldera/sdk";
import { localZone, noiseState, sortByDistance } from "./model";
import { todCells } from "./TimeOfDayChart";
import { NoiseOverview } from "./NoiseOverview";
import { StationNoise } from "./StationNoise";

const N = 125;
const periods = Array.from({ length: N }, (_, i) => 2 ** ((i - 60) / 8));
const grid = (f: (p: number) => number | null) => periods.map(f);
// Shapes near the published models, enough for the charts.
const nlnm = grid((p) => (p >= 0.1 ? -168 + 10 * Math.log10(p) : null));
const nhnm = grid((p) => (p >= 0.1 ? -95 + 5 * Math.log10(p) : null));
const curve = (off: number) => grid((p) => (p >= 0.03 && p <= 150 ? -140 + off + 8 * Math.log10(p) : null));

function channel(sid: string, over: Partial<NoiseChannel>): NoiseChannel {
  return { sid, response: "full", units: "M/S", last_segment: "2026-12-06T08:00:00Z", flags: [], segments: 12, median: curve(0), mode: curve(0), p10: curve(-4), p90: curve(4), nlnm_distance_db: 25, below_nlnm_pct: 0, above_nhnm_pct: 0, bands: [{ name: "cultural", db: -130 }, { name: "microseism-secondary", db: -140 }], live: null, ...over };
}

const overview = {
  periods, nlnm, nhnm, db_min: -200, db_max: -50, at: "2026-12-06T09:00:00Z", hours: 24,
  bands: [{ name: "cultural", min_period_s: 0.1, max_period_s: 1 }, { name: "microseism-secondary", min_period_s: 2, max_period_s: 8 }],
  channels: [
    channel("FDSN:XX_ST01_00_H_H_Z", { nlnm_distance_db: 18 }),
    channel("FDSN:XX_ST01_00_H_H_N", { nlnm_distance_db: 40, flags: [{ kind: "psd-noisy", severity: "warning", since: "2026-12-06T06:00:00Z", detail: "median PSD above the NHNM at 60% of periods over 6 h" }] }),
    channel("FDSN:XX_ST02_00_H_H_Z", { nlnm_distance_db: -12, flags: [{ kind: "psd-dead", severity: "fault", since: "2026-12-06T06:00:00Z", detail: "below" }] }),
    channel("FDSN:XX_ST03_00_H_H_Z", { segments: 0, nlnm_distance_db: null, median: grid(() => null), live: { from: "2026-12-06T08:30:00Z", windows: 4, db: curve(2) } }),
    channel("FDSN:XX_ST04_00_E_N_Z", { response: "none", segments: 0, nlnm_distance_db: null }),
  ],
};

const ppsd = {
  periods, nlnm, nhnm, db_min: -200, db_max: -50, sid: "FDSN:XX_ST01_00_H_H_Z", from: "2026-11-29T09:00:00Z", to: "2026-12-06T09:00:00Z", bands: overview.bands,
  summary: { segments: 12, median: curve(0), mode: curve(0), p10: curve(-4), p90: curve(4), nlnm_distance_db: 18, below_nlnm_pct: 0, above_nhnm_pct: 0, bands: [{ name: "cultural", db: -130 }, { name: "microseism-secondary", db: -140 }] },
  histogram: periods.map((p) => (p >= 0.03 && p <= 150 ? { o: 55, c: [1, 4, 6, 1] } : { o: 0, c: [] })),
  time_of_day: Array.from({ length: 48 }, (_, h) => curve(h >= 16 && h < 34 ? 6 : 0)),
  band_series: Array.from({ length: 12 }, (_, i) => ({ start: new Date(Date.UTC(2026, 11, 6, i)).toISOString(), db: [-130 + (i % 2), -140] })),
  status: { sid: "FDSN:XX_ST01_00_H_H_Z", response: "full", units: "M/S", nlnm_distance_db: 18, below_nlnm_pct: 0, above_nhnm_pct: 0, flags: [] },
  live: null,
};

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

function mount(el: React.ReactNode, at = "/") {
  const shell = { app: { id: "stations", basePath: "/stations" }, user: { subject: "a", principal: "user:a" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[at]}>{el}</MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

describe("noise model", () => {
  it("states and order by distance from the NLNM", () => {
    const states = overview.channels.map((c) => noiseState(c));
    expect(states).toEqual(["ok", "noisy", "dead", "pending", "none"]);
    const far = sortByDistance(overview.channels, "far");
    expect(far.ranked.map((c) => c.sid.split("_")[1] + c.sid.slice(-1))).toEqual(["ST01N", "ST01Z", "ST02Z", "ST03Z"]);
    expect(far.noResponse).toHaveLength(1);
    expect(sortByDistance(overview.channels, "near").ranked[0]!.sid).toBe("FDSN:XX_ST02_00_H_H_Z");
  });

  it("rotates the day into the shown zone and measures against the day's median", () => {
    const rows = Array.from({ length: 48 }, (_, h) => [h === 2 ? -120 : -130, null]);
    const r = todCells(rows, 14, "relative");
    expect(r.cells[16]![0]).toBe(10);
    expect(r.cells[2]![0]).toBe(0);
    expect(r.cells[0]![1]).toBeNull();
    expect(r.hi).toBe(3); // one outlying half hour does not set the scale; at least ±3 dB
    expect(todCells(rows, 0, "absolute").cells[2]![0]).toBe(-120);
  });

  it("reads the observatory's zone, or the browser's", () => {
    const at = new Date("2026-12-06T09:00:00Z");
    expect(localZone("Asia/Jakarta", at)).toEqual({ shift: 14, name: "Asia/Jakarta, UTC+7" });
    expect(localZone("Asia/Jayapura", at).shift).toBe(18);
    expect(localZone("", at).name.startsWith("UTC")).toBe(true);
    expect(localZone("Nowhere/City", at).shift).toBe(Math.round(-at.getTimezoneOffset() / 30));
  });
});

describe("noise views", () => {
  beforeEach(() => {
    setLocale("en");
    setToken("t");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const u = new URL(input, "http://x");
        if (u.pathname === "/api/qc/v1/qc/noise") return json(overview);
        if (u.pathname === "/api/qc/v1/qc/noise/ppsd") return json({ ...ppsd, sid: u.searchParams.get("sid") });
        return json({ error: "not found" }, 404);
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("draws one small PSD per channel, furthest from the NLNM first, and lists channels without a response", async () => {
    mount(<NoiseOverview />);
    const grid = await screen.findByRole("list", { name: "Channels by distance from the NLNM" });
    const tiles = grid.querySelectorAll("li a");
    expect(tiles).toHaveLength(4);
    expect(tiles[0]!.getAttribute("href")).toBe("/stations/ST01?tab=noise&sid=FDSN%3AXX_ST01_00_H_H_N");
    expect(screen.getByRole("img", { name: /XX\.ST02\.00\.HHZ: dead/ })).toBeTruthy();
    expect(screen.getByText("Channels without an instrument response")).toBeTruthy();
    expect(screen.getByText("XX.ST04.00.ENZ")).toBeTruthy();
  });

  it("shows a station channel's PPSD, time of day and band levels", async () => {
    mount(<StationNoise station="ST01" />, "/?sid=FDSN:XX_ST01_00_H_H_N");
    expect(await screen.findByRole("img", { name: /Probabilistic PSD of FDSN:XX_ST01_00_H_H_N from 12 hour segments/ })).toBeTruthy();
    expect(screen.getByText("Noisy channel")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Noise by time of day/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Band noise levels of 12 hour segments/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /HHZ/ }));
    await waitFor(() => expect(screen.getByRole("img", { name: /PSD of FDSN:XX_ST01_00_H_H_Z/ })).toBeTruthy());
  });
});
