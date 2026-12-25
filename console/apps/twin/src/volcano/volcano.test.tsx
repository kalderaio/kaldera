import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { contourRings } from "./Scene3D";
import { ForwardPage } from "./ForwardPage";
import { defaultForm, formFromSource, sourceFromForm } from "./SourceForm";
import { VolcanoIndex, VolcanoTwinPage, latest } from "./VolcanoTwinPage";
import { radialProfile, sciText } from "./geometry";
import { twinVolcanoApi, volcanoData } from "./test/fixtures";

const VIEWER = ["twin.state.read", "twin.volcanoes.read", "twin.forwardRuns.list", "events.catalogues.get", "events.assessments.read", "deformation.solutions.read", "fdsnws.streams.read"];
const ANALYST = [...VIEWER, "twin.forwardRuns.update"];

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

function stub(allowed: string[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      calls.push({ method: init?.method ?? "GET", path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      return twinVolcanoApi(u.pathname + u.search, init) ?? json({ error: "not found" }, 404);
    }),
  );
  return calls;
}

function mount(path: string, el: ReactNode, route: string) {
  const shell = { app: { id: "twin", basePath: "/twin" }, user: { subject: "a@example.org", principal: "user:a@example.org" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={el} />
            <Route path="/twin/volcano/:id" element={<p>volcano page</p>} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return shell;
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("volcano geometry", () => {
  it("draws the ground through the summit and the stations, falling away beyond the last", () => {
    const h = radialProfile(2900, [{ r: 2000, z: 2000 }, { r: 5000, z: 1100 }]);
    expect(h(0)).toBe(2900);
    expect(h(1000)).toBeCloseTo(2450);
    expect(h(5000)).toBe(1100);
    expect(h(8000)).toBeLessThan(1100);
    expect(h(1e6)).toBe(0);
  });

  it("traces contours as closed rings around a cone", () => {
    const rings = contourRings((e, n) => Math.max(0, 3000 - Math.hypot(e, n) * 0.4), 7000);
    expect(rings.map((r) => r.z)).toEqual([3000, 2500, 2000, 1500, 1000, 500].filter((z) => z < 3000 && z > 200));
    const r2000 = rings.find((r) => r.z === 2000)!;
    expect(r2000.pts).toHaveLength(72);
    for (const p of r2000.pts) expect(Math.hypot(p.e, p.n)).toBeCloseTo(2500, -1);
  });

  it("writes large and small numbers with a power of ten", () => {
    const f = (n: number) => n.toFixed(2);
    expect(sciText(2_390_000, f)).toBe("2.39 × 10⁶");
    expect(sciText(-0.00012, f)).toBe("-1.20 × 10⁻⁴");
    expect(sciText(250, f)).toBe("250.00");
  });

  it("takes the last reading at or before a bin", () => {
    expect(latest([1, null, 3, null], 3)).toBe(3);
    expect(latest([null, null], 1)).toBeNull();
    expect(latest([5, 6], 9)).toBe(6);
  });
});

describe("source form", () => {
  it("starts from the preferred model and gives the service's source", () => {
    const d = volcanoData();
    const f = defaultForm(d.scene.source as never);
    const { source, error } = sourceFromForm(f);
    expect(error).toBeNull();
    expect(source).toMatchObject({ kind: "mogi", depth_km: expect.closeTo(d.scene.source!.depth_km, 2) });
  });

  it("checks the service's rules before asking it", () => {
    const f = defaultForm(null);
    expect(sourceFromForm({ ...f, depth_km: "" }).error).toBe("fErrNumber");
    expect(sourceFromForm({ ...f, depth_km: "40" }).error).toBe("fErrDepth");
    expect(sourceFromForm({ ...f, dv_m3_per_yr: "0" }).error).toBe("fErrDv");
    const ok = { ...f, kind: "okada" as const };
    expect(sourceFromForm(ok).error).toBeNull();
    expect(sourceFromForm({ ...ok, opening_m_per_yr: "0" }).error).toBe("fErrNoSlip");
    expect(sourceFromForm({ ...ok, depth_km: "0.5", dip_deg: "90", width_km: "3" }).error).toBe("fErrAboveGround");
    expect(sourceFromForm({ ...ok, dip_deg: "95" }).error).toBe("fErrDip");
  });

  it("loads a saved run's source back into the form", () => {
    const f = formFromSource({ kind: "okada", east_km: 1, north_km: -1, depth_km: 3, dv_m3_per_yr: null, strike_deg: 90, dip_deg: 45, length_km: 2, width_km: 1, strike_slip_m_per_yr: 0, dip_slip_m_per_yr: 0.1, opening_m_per_yr: 0 });
    expect(f).toMatchObject({ kind: "okada", strike_deg: "90", dip_slip_m_per_yr: "0.1", dv_m3_per_yr: "1000000" });
  });
});

describe("volcano pages", () => {
  it("opens the first volcano from the index", async () => {
    stub(VIEWER);
    mount("/twin/volcano", <VolcanoIndex />, "/twin/volcano");
    expect(await screen.findByText("volcano page")).toBeTruthy();
  });

  it("shows the fused state, the scene in three drawings and the source together", async () => {
    stub(VIEWER);
    mount("/twin/volcano/volcano1", <VolcanoTwinPage />, "/twin/volcano/:id");
    expect(await screen.findByRole("heading", { name: "Volcano 1 twin" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getAllByText("Alert level").length).toBeGreaterThan(0);
    expect(await screen.findByRole("img", { name: /Block view of the volcano with 6 stations/ })).toBeTruthy();
    expect(screen.getByText("Preferred source")).toBeTruthy();
    expect(screen.getByText(/Ground is schematic/)).toBeTruthy();
    expect(screen.getByText("Dome outline: later")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "Cross-section" }));
    expect(screen.getByRole("img", { name: /Cross-section from/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Map" }));
    expect(screen.getByRole("img", { name: /Map of the volcano with 6 stations/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: "Earthquakes" }));
    expect((screen.getByRole("switch", { name: "Earthquakes" }) as HTMLInputElement).getAttribute("aria-checked") ?? "false").not.toBe("true");
    expect(screen.getByRole("group", { name: "Time series" })).toBeTruthy();
  });

  it("shows the thermal cameras' regions against their limits, the hotspots and the standing alarms", async () => {
    stub([...VIEWER, "thermal.data.read"]);
    mount("/twin/volcano/volcano1", <VolcanoTwinPage />, "/twin/volcano/:id");
    const card = (await screen.findByRole("heading", { name: "Thermal" }, { timeout: 8000 })).closest("section")!.parentElement!;
    expect(within(card).getByRole("img", { name: /Lava dome: 172\.4 °C, At or over its limit, Limit 150 °C/ })).toBeTruthy();
    expect(within(card).getByRole("img", { name: /Whole frame: 46 °C, Within its baseline/ })).toBeTruthy();
    expect(within(card).getByText("3 pixels in 24 h")).toBeTruthy();
    expect(within(card).getByText(/Lava dome: p95 172\.4 °C/)).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Open Crater rim, thermal" }).getAttribute("href")).toBe("/thermal/cameras/FDSN%3AXX_STN01_CM_Y_I_T");
    expect(screen.getByText("Hottest region (°C)")).toBeTruthy();
    expect(screen.getByText("Hotspot VRP (MW)")).toBeTruthy();
  });

  it("moves the scene back in time with the slider", async () => {
    const calls = stub(VIEWER);
    mount("/twin/volcano/volcano1", <VolcanoTwinPage />, "/twin/volcano/:id");
    const slider = await screen.findByLabelText("Time shown", {}, { timeout: 8000 });
    fireEvent.change(slider, { target: { value: "10" } });
    expect(await screen.findByRole("button", { name: "Back to live" })).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/scene") && c.method === "GET")).toBe(true));
    expect(await screen.findByText(/^As of .*with the earthquakes/)).toBeTruthy();
  });

  it("says when the volcano is unknown", async () => {
    stub(VIEWER);
    mount("/twin/volcano/nowhere", <VolcanoTwinPage />, "/twin/volcano/:id");
    expect(await screen.findByText("volcano not found", {}, { timeout: 8000 })).toBeTruthy();
  });

  it("forward models: a viewer sees the fit and the runs but cannot save or change them", async () => {
    stub(VIEWER);
    mount("/twin/volcano/volcano1/models", <ForwardPage />, "/twin/volcano/:id/models");
    expect(await screen.findByRole("heading", { name: "Forward models: Volcano 1" }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByText("6 / 6")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save run" })).toBeNull();
    const runs = await screen.findByRole("table", { name: "Saved runs" });
    expect(within(runs).getByText("Preferred source, checked")).toBeTruthy();
    expect((within(runs).getByRole("button", { name: "Delete Preferred source, checked" }) as HTMLButtonElement).getAttribute("aria-disabled") === "true" || (within(runs).getByRole("button", { name: "Delete Preferred source, checked" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Depth (km)"), { target: { value: "45" } });
    expect(screen.getByRole("alert").textContent).toContain("Depth must be between");
    fireEvent.click(screen.getByRole("radio", { name: "Rectangle (Okada)" }));
    expect(screen.getByLabelText("Strike (°)")).toBeTruthy();
  });

  it("forward models: an analyst saves a run with its inputs", async () => {
    const calls = stub(ANALYST);
    mount("/twin/volcano/volcano1/models", <ForwardPage />, "/twin/volcano/:id/models");
    await screen.findByText("6 / 6", {}, { timeout: 8000 });
    fireEvent.click(await screen.findByRole("button", { name: "Save run" }));
    const dialog = await screen.findByRole("dialog", { name: "Save run" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Deeper try" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/runs"))).toBe(true));
    const body = calls.find((c) => c.method === "POST" && c.path.endsWith("/runs"))!.body as { title: string; source: { kind: string } };
    expect(body.title).toBe("Deeper try");
    expect(body.source.kind).toBe("mogi");
  });
});
