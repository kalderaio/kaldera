import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@kalderaio/i18n";
import { setToken, type StreamInfo } from "@kalderaio/sdk";
import { RsamPage } from "./RsamPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const rs = (station: string): StreamInfo => ({ sid: `FDSN:XX_${station}_RS_U_X_Z`, network: "XX", station, location: "RS", channel: "UXZ", kind: "scalar", sample_rate: 1 / 60, sensor: "" });

let series: URLSearchParams[] = [];

function mount(path: string) {
  series = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/fdsnws/v1/streams") return json({ streams: [rs("S01"), rs("S02")] });
      series.push(u.searchParams);
      return json({ sid: u.searchParams.get("sid"), kind: "scalar", sample_rate: 1 / 60, start: u.searchParams.get("start"), end: u.searchParams.get("end"), decimated: false, points: [] });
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
