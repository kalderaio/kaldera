/** The locate panel against a stubbed locator and catalogue: a trial with weights and a fixed depth, then saving it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setToken } from "@openkaldera/sdk";
import { WaveClient, type PhasePick } from "@openkaldera/wavecharts";
import { eventSchema, volcanoSchema } from "../../../api";
import { DEFAULT_SETTINGS } from "../../../shared/util";
import { dockContext, type DockContext } from "../context";
import { LocatePanel } from "./LocatePanel";

const T0 = Date.parse("2026-12-05T10:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const SIDS = ["FDSN:XX_STA_00_HH_Z", "FDSN:XX_STB_00_HH_Z", "FDSN:XX_STC_00_HH_Z"];
const picks: PhasePick[] = SIDS.map((sid, i) => ({ id: `p${i}`, trackId: sid, sid, phase: "P", time: T0 + 1000 + i * 200 }));

const origin = (method: string, mode: string, depth: number, extra: Record<string, unknown> = {}) => ({
  id: method, time: iso(T0), latitude: -7.54, longitude: 100.44, depth_km: depth, method, evaluation_mode: mode, evaluation_status: "preliminary",
  semi_major_km: 0.4, semi_minor_km: 0.2, azimuth_deg: 30, depth_uncertainty_km: 0.5, rms_s: 0.05, azimuthal_gap_deg: 120, used_phase_count: 3, created_at: iso(T0),
  arrivals: SIDS.map((sid, i) => ({ sid, phase: "P", residual_s: 0.01 * (i - 1), distance_km: 2 + i, azimuth_deg: 90 * i, weight: 1 })),
  ...extra,
});
const auto = origin("nonlinloc-generic-v1", "automatic", 2);
const event = eventSchema.parse({
  id: "e1", volcano: "volcano1", time: iso(T0), duration_s: 20, type: "VTA", evaluation_mode: "manual", evaluation_status: "preliminary",
  created_at: iso(T0), updated_at: iso(T0), version: 4,
  picks: picks.map((p) => ({ sid: p.sid, phase: "P", time: iso(p.time) })),
  origin: auto, origins: [auto],
});
const volcano = volcanoSchema.parse({
  id: "volcano1", display_name: "Volcano 1", timezone: "UTC",
  location: { vp_km_s: 3, model: { name: "generic", layers: [{ top_km: -3, vp_km_s: 2.5 }] }, models: [{ name: "faster", layers: [{ top_km: -3, vp_km_s: 3.5 }] }] },
});

let calls: { method: string; path: string; body: unknown }[];
let locateStatus = 200;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  setToken("test-token");
  calls = [];
  locateStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ method: init?.method ?? "GET", path: u.pathname, body });
      if (u.pathname === "/api/fdsnws/v1/inventory")
        return json({ networks: [{ code: "XX", stations: [["STA", 0.01], ["STB", -0.01], ["STC", 0.02]].map(([code, d]) => ({ code, latitude: -7.54 + (d as number), longitude: 100.44 + (d as number), elevation_m: 1500 })) }] });
      if (u.pathname === "/api/locator/v1/events/e1/locate") {
        if (locateStatus !== 200) return json({ error: "busy" }, locateStatus);
        return json({
          event_id: "e1", based_on_version: 4, volcano: "volcano1",
          origin: origin("nonlinloc-faster-v1", "automatic", body.depth_km ?? 2.6, { id: "", depth_type: body.depth_km === null ? "from location" : "operator assigned", depth_uncertainty_km: body.depth_km === null ? 0.3 : null }),
          arrivals: SIDS.map((sid, i) => ({ sid, phase: "P", residual_s: 0.02 * i, distance_km: 2 + i, azimuth_deg: 90 * i, weight: body.picks[i].weight })),
          options: { model: body.model, depth_km: body.depth_km, weights: body.picks.filter((p: { weight: number }) => p.weight !== 1).map((p: { sid: string; phase: string; weight: number }) => ({ sid: p.sid, phase: p.phase, weight: p.weight })) },
        });
      }
      if (u.pathname === "/api/events/v1/events/e1/origin" && init?.method === "PUT") {
        const o = { ...body.origin, id: "o9", created_at: iso(T0), arrivals: body.arrivals };
        return json({ ...event, version: 5, origin: o, origins: [auto, o] });
      }
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function ctxOf(patch: Partial<DockContext> = {}): DockContext {
  return dockContext({ client: new WaveClient({ token: () => null, inline: true }), settings: DEFAULT_SETTINGS, volcano, catalogue: "main", event, picks, readOnly: false, onEventChanged: vi.fn(), ...patch }, true);
}

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{children}</QueryClientProvider>);
}

describe("locate panel", () => {
  it("asks to save the event first, and to pick", () => {
    wrap(<LocatePanel ctx={ctxOf({ event: null })} />);
    expect(screen.getByText("No saved event to locate")).toBeTruthy();
    cleanup();
    wrap(<LocatePanel ctx={ctxOf({ picks: [] })} />);
    expect(screen.getByText("No P or S picks")).toBeTruthy();
  });

  it("runs a trial from the keyboard with a pick weighted and the depth fixed, then saves it as the analyst's", async () => {
    const ctx = ctxOf();
    wrap(<LocatePanel ctx={ctx} />);
    const grid = screen.getByRole("grid", { name: "Picks used by the trial" });
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);

    fireEvent.change(screen.getByRole("combobox", { name: "Velocity model" }), { target: { value: "faster" } });
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "-" });
    expect((screen.getByRole("combobox", { name: "Weight of XX.STB P" }) as HTMLSelectElement).value).toBe("0.5");
    fireEvent.keyDown(grid, { key: "d" });
    const depth = screen.getByRole("textbox", { name: "Fixed depth in km below sea level" });
    fireEvent.change(depth, { target: { value: "1.5" } });
    fireEvent.keyDown(grid, { key: "Enter" });

    await screen.findByText("Trial");
    const sent = calls.find((c) => c.path.endsWith("/locate"))!.body as { model: string; depth_km: number; picks: { weight: number }[] };
    expect(sent.model).toBe("faster");
    expect(sent.depth_km).toBe(1.5);
    expect(sent.picks.map((p) => p.weight)).toEqual([1, 0.5, 1]);
    expect(screen.getByRole("img", { name: /Epicentres of the solutions/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /depth section of the solutions/ })).toBeTruthy();
    expect(screen.getAllByText("1.50 *").length).toBe(1);

    fireEvent.keyDown(grid, { key: "s" });
    await waitFor(() => expect(ctx.onEventChanged).toHaveBeenCalled());
    const put = calls.find((c) => c.method === "PUT")!.body as { based_on_version: number; origin: { method: string; evaluation_mode: string; options: { model: string; depth_km: number } } };
    expect(put.based_on_version).toBe(4);
    expect(put.origin.method).toBe("manual-nonlinloc-faster-v1");
    expect(put.origin.evaluation_mode).toBe("manual");
    expect(put.origin.options).toMatchObject({ model: "faster", depth_km: 1.5 });
  });

  it("does not save a trial of picks that are not saved, nor for a reader", async () => {
    wrap(<LocatePanel ctx={ctxOf({ picks: picks.map((p, i) => (i === 0 ? { ...p, time: p.time + 300 } : p)) })} />);
    fireEvent.click(screen.getByRole("button", { name: "Locate" }));
    await screen.findByText("Trial");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Save the picks first/)).toBeTruthy();
    cleanup();
    wrap(<LocatePanel ctx={ctxOf({ readOnly: true })} />);
    expect(screen.getByRole("button", { name: "Save" }).getAttribute("title")).toBe("You cannot change this event");
  });

  it("needs three picks on, and says when the locator is busy", async () => {
    wrap(<LocatePanel ctx={ctxOf()} />);
    const grid = screen.getByRole("grid");
    fireEvent.keyDown(grid, { key: " " });
    expect(screen.getByText(/a location needs at least 3/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Locate" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(grid, { key: "1" });
    locateStatus = 503;
    fireEvent.click(screen.getByRole("button", { name: "Locate" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/busy or unavailable/);
  });
});
