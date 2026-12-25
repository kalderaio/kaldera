import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { setToken, type StreamInfo } from "@openkaldera/sdk";
import { RsamPage } from "./RsamPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const rs = (station: string): StreamInfo => ({ sid: `FDSN:XX_${station}_RS_U_X_Z`, network: "XX", station, location: "RS", channel: "UXZ", kind: "scalar", sample_rate: 1 / 60, sensor: "" });

const spectral = (station: string): StreamInfo[] => [
  { ...rs(station), sid: `FDSN:XX_${station}_FI_U_X_Z`, location: "FI" },
  { ...rs(station), sid: `FDSN:XX_${station}_DS_U_X_Z`, location: "DS" },
];

const POINTS = [{ t: "2026-11-01T00:05:00Z", min: 900, max: 900 }, { t: "2026-11-01T00:06:00Z", min: 400, max: 400 }];

let series: URLSearchParams[] = [];

function mount(path: string, streams = [rs("S01"), rs("S02")], points: unknown[] = [], minutes = "") {
  series = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/fdsnws/v1/streams") return json({ streams });
      if (u.pathname === "/api/qc/v1/qc/minutes") return new Response(u.searchParams.get("clipped") === "true" ? minutes : "", { status: 200 });
      series.push(u.searchParams);
      return json({ sid: u.searchParams.get("sid"), kind: "scalar", sample_rate: 1 / 60, start: u.searchParams.get("start"), end: u.searchParams.get("end"), decimated: false, points });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<RsamPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("rsam page deep links", () => {
  it("opens on the linked stream's station and window", async () => {
    mount("/rsam?sid=FDSN:XX_S02_RS_U_X_Z&start=2026-11-01T00:00:00Z&end=2026-11-02T00:00:00Z");
    const select = (await screen.findByLabelText("Station")) as HTMLSelectElement;
    expect(select.value).toBe("S02");
    expect((screen.getByLabelText("From (UTC)") as HTMLInputElement).value).toBe("2026-11-01T00:00");
    expect((screen.getByLabelText("To (UTC)") as HTMLInputElement).value).toBe("2026-11-02T00:00");
    await vi.waitFor(() => expect(series.some((p) => p.get("sid") === "FDSN:XX_S02_RS_U_X_Z" && p.get("start") === "2026-11-01T00:00:00.000Z")).toBe(true));
  });

  it("falls back to the first station and the default range for an unknown stream and a reversed window", async () => {
    mount("/rsam?sid=FDSN:XX_NOPE_RS_U_X_Z&start=2026-11-02T00:00:00Z&end=2026-11-01T00:00:00Z");
    expect(((await screen.findByLabelText("Station")) as HTMLSelectElement).value).toBe("S01");
    expect(screen.queryByLabelText("From (UTC)")).toBeNull();
    expect(screen.getByRole("button", { name: "1 day" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("rsam page charts", () => {
  const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

  it("draws the default charts the station has, adds one on request and remembers it", async () => {
    mount("/rsam?station=S01", [rs("S01"), ...spectral("S01")]);
    expect(await screen.findByRole("region", { name: "RSAM at XX.S01" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Frequency Index at XX.S01" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "DSAR at XX.S01" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "DSAR" }));
    expect(screen.getByRole("region", { name: "DSAR at XX.S01" })).toBeTruthy();
    cleanup();
    mount("/rsam?station=S01", [rs("S01"), ...spectral("S01")]);
    expect(await screen.findByRole("region", { name: "DSAR at XX.S01" })).toBeTruthy();
  });

  it("says how many RSAM minutes were clipped", async () => {
    const raw = { ...rs("S01"), sid: "FDSN:XX_S01__E_H_Z", location: "", channel: "EHZ", kind: "waveform", sample_rate: 100 } as StreamInfo;
    const minute = { sid: raw.sid, minute: "2026-11-01T00:05:00Z", sample_rate: 100, expected: 6000, samples: 6000, gaps: 0, min: -2048, max: 2047, mean: 0, rms: 900, clipped: 1200, flat: false, latency_hist: [], latency_max: 1 };
    mount("/rsam?station=S01&start=2026-11-01T00:00:00Z&end=2026-11-01T01:00:00Z", [rs("S01"), raw], POINTS, JSON.stringify(minute));
    expect(await screen.findByText(/Clipped minutes: 1\./)).toBeTruthy();
    expect(screen.getByText("Clipped")).toBeTruthy();
  });

  it("says why a chart cannot be turned on, and keeps the last one", async () => {
    mount("/rsam?station=S01");
    await screen.findByRole("region", { name: "RSAM at XX.S01" });
    expect(pressed("RSAM")).toBe("true");
    for (const [name, why] of [["RSAM", "At least one chart stays on"], ["DR", /has no DR streams/], ["SSAM", /not registered/]] as const) {
      const b = screen.getByRole("button", { name });
      expect(b.getAttribute("aria-disabled")).toBe("true");
      expect(b.getAttribute("title")).toMatch(why);
      fireEvent.click(b);
    }
    expect(screen.getByRole("region", { name: "RSAM at XX.S01" })).toBeTruthy();
    expect(screen.getByText(/has no SSAM, Frequency Index or DSAR streams/)).toBeTruthy();
  });
});
