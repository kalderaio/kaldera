import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { setToken, type StreamHealth } from "@openkaldera/sdk";
import { StreamHealthPage } from "./StreamHealthPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const at = new Date().toISOString();
const stream = (sid: string): StreamHealth => ({ sid, gateway_last_end: at, ingest_last_end: at, archive_last_end: at, stops_at: null, root_cause: null, quality: [] });
const REPORT = { at, healthy: true, incidents_by_layer: {}, incidents: [], open: [], streams: [stream("FDSN:XX_S01_00_H_H_Z"), stream("FDSN:XX_S02_00_H_H_Z")] };
let series: URLSearchParams[] = [];

function mount(path: string) {
  series = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/health/v1/health") return json(REPORT);
      if (u.pathname.endsWith("/series")) {
        series.push(u.searchParams);
        return json({ sid: u.searchParams.get("sid"), kind: "waveform", sample_rate: 100, start: u.searchParams.get("start"), end: u.searchParams.get("end"), decimated: true, points: [] });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<StreamHealthPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("stream health deep links", () => {
  it("opens the linked stream over the linked window", async () => {
    mount("/stream-health?sid=XX_S02_00_H_H_Z&start=2026-11-01T00:00:00Z&end=2026-11-01T06:00:00Z");
    expect(await screen.findByRole("heading", { name: "FDSN:XX_S02_00_H_H_Z" })).toBeTruthy();
    await waitFor(() => expect(series.some((p) => p.get("sid") === "FDSN:XX_S02_00_H_H_Z" && p.get("start") === "2026-11-01T00:00:00.000Z" && p.get("end") === "2026-11-01T06:00:00.000Z")).toBe(true));
  });

  it("charts the last hour for a reversed window, and opens nothing for an unknown stream", async () => {
    mount("/stream-health?sid=FDSN:XX_S01_00_H_H_Z&start=2026-11-02T00:00:00Z&end=2026-11-01T00:00:00Z");
    expect(await screen.findByRole("heading", { name: "FDSN:XX_S01_00_H_H_Z" })).toBeTruthy();
    await waitFor(() => expect(series.length).toBeGreaterThan(0));
    const p = series.at(-1)!;
    expect(Date.parse(p.get("end")!) - Date.parse(p.get("start")!)).toBe(3600_000);
    cleanup();
    mount("/stream-health?sid=FDSN:XX_S09_00_H_H_Z");
    expect(await screen.findByRole("heading", { name: "Stream health" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^FDSN:/ })).toBeNull();
  });
});
