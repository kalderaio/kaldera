import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { aslMessages } from "./messages";
import { fromSummit, local, nearestRiver, offset, radius, surfaceLimits } from "./model";
import { CalibrationPage } from "./CalibrationPage";
import { SourcesPage } from "./SourcesPage";
import { aslApi, CALIBRATIONS } from "./test/fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["asl.sources.read"];
const REVIEWER = [...VIEWER, "asl.calibrations.run", "events.settings.update"];
const HYPO = Array.from({ length: 4 }, (_, i) => ({ id: `ev-${i}`, time: new Date(Date.now() - (i + 1) * 86400_000).toISOString(), type: "VTA", latitude: -7.54, longitude: 100.44, depth_km: 2, magnitude: 1.2 }));

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        writes.push({ method: init.method, path: u.pathname, body });
        if (u.pathname === "/api/events/v1/settings/volcano1") return json({ version: 8, doc: body.doc });
        if (u.pathname.endsWith("/review")) return json({ ...JSON.parse(await aslApi(`/api/asl/v1/calibrations/${CALIBRATIONS.pending}`)!.text()), review: body.decision });
        return json({ id: "cal-3", volcano: "volcano1", status: "queued", review: "pending" }, 202);
      }
      if (u.pathname === "/api/events/v1/settings/volcano1") return json({ version: 7, doc: { display_name: "Volcano 1", asl: { enabled: true, stations: ["XX.S00"], site_factors: { "XX.S00": 1.6 } } } });
      if (u.pathname === "/api/events/v1/hypocenters") return json({ rows: HYPO });
      if (u.pathname === "/api/lahar/v1/rivers")
        return json({ rivers: [{ id: "gamma", display_name: "Gamma", channel: [[100.4457, -7.5407], [100.42, -7.56]] }] });
      if (u.pathname === "/api/obslog/v1/posts") return json({ posts: [{ id: "post-1", volcano: "volcano1", display_name: "Charlie", lat: -7.6, lon: 100.43, active: true }] });
      return aslApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode) {
  const shell = { app: { id: "rsam", basePath: "/rsam" }, user: { subject: "r@kaldera.local", principal: "user:r@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={el} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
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

describe("asl messages", () => {
  const params = (s: string) => [...s.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1]).sort();
  it("has the same keys and parameters in English and Indonesian", () => {
    const { en, id } = aslMessages;
    expect(Object.keys(id).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect([k, ...new Set(params(id[k]))]).toEqual([k, ...new Set(params(en[k]))]);
  });
});

describe("source geometry", () => {
  const summit = { lat: -7.5407, lon: 100.4457 };
  it("round-trips the local frame and names the direction from the summit", () => {
    const p = offset(summit, -1800, -1400);
    const back = local(summit, p);
    expect(back.e).toBeCloseTo(-1800, 3);
    expect(back.n).toBeCloseTo(-1400, 3);
    expect(fromSummit({ e_m: -1800, n_m: -1400 })).toEqual({ metres: Math.hypot(1800, 1400), dir: "SW" });
    expect(fromSummit({ e_m: 0, n_m: 500 }).dir).toBe("N");
  });
  it("measures to the nearest point of a river's channel, not its vertices", () => {
    const a = offset(summit, -1000, 0);
    const b = offset(summit, 1000, 0);
    const r = nearestRiver([{ id: "r", display_name: "R", channel: [[a.lon, a.lat], [b.lon, b.lat]] }], offset(summit, 0, 300));
    expect(r?.metres).toBeCloseTo(300, 0);
  });
  it("sizes marks by amplitude and limits the surface's colours to the best value and the 90th percentile", () => {
    expect(radius(1, 1, 9)).toBe(3);
    expect(radius(9, 1, 9)).toBe(10);
    expect(radius(null, 1, 9)).toBe(5);
    expect(surfaceLimits([5, null, 1, 2, 3, 4, 6, 7, 8, 9, 10])).toEqual({ lo: 1, hi: 9 });
  });
});

describe("seismic sources", () => {
  it("draws the track, the tiles, the chosen window and DR, with links to the nearest river and post", async () => {
    stub(VIEWER.concat("lahar.status.read", "obslog.log.read"));
    mount("/rsam/sources?range=6h", <SourcesPage />);
    expect(await screen.findByRole("group", { name: /Map of the source track/ })).toBeTruthy();
    expect(screen.getByText("Latest source")).toBeTruthy();
    expect(screen.getAllByText(/km south-west of the summit/).length).toBeGreaterThan(0);
    expect(await screen.findByRole("img", { name: /Misfit over the grid/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Nearest river: Gamma/ }).getAttribute("href")).toBe("/lahar/flow?volcano=volcano1&river=gamma");
    expect(screen.getByRole("link", { name: /Post Charlie/ }).getAttribute("href")).toBe("/obslog/log/new?volcano=volcano1&post=post-1");
    expect(await screen.findByRole("img", { name: /Reduced displacement, Surface waves/ })).toBeTruthy();
    expect(screen.getByText("Standing")).toBeTruthy();
    const slider = screen.getByRole("slider", { name: /^Window/ });
    fireEvent.change(slider, { target: { value: "0" } });
    await waitFor(() => expect(screen.getByRole("heading", { name: /Window at/ }).textContent).toContain(slider.getAttribute("aria-valuetext")!));
  });

  it("keeps people without the permission out", async () => {
    stub([]);
    mount("/rsam/sources", <SourcesPage />);
    expect(await screen.findByText("You can't see seismic sources")).toBeTruthy();
  });
});

describe("site factor calibration", () => {
  it("shows the factors against those before; a viewer may neither run nor review", async () => {
    stub(VIEWER);
    mount(`/rsam/sources/calibration?cal=${CALIBRATIONS.pending}`, <CalibrationPage />);
    expect(await screen.findByRole("img", { name: /Site factors \(log scale/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Accept and apply/ }).getAttribute("aria-disabled") ?? screen.getByRole("button", { name: /Accept and apply/ }).hasAttribute("disabled")).toBeTruthy();
    expect(await screen.findByText("Run calibration")).toBeTruthy();
  });

  it("on accepting writes the factors to the volcano's settings before the review, and runs a calibration from chosen events", async () => {
    const { writes } = stub(REVIEWER);
    mount(`/rsam/sources/calibration?cal=${CALIBRATIONS.pending}`, <CalibrationPage />);
    const accept = await screen.findByRole("button", { name: /Accept and apply/ });
    await waitFor(() => expect(accept.hasAttribute("disabled") || accept.getAttribute("aria-disabled") === "true").toBe(false));
    fireEvent.click(accept);
    await waitFor(() => expect(writes.some((w) => w.path.endsWith("/review"))).toBe(true));
    const put = writes.find((w) => w.path === "/api/events/v1/settings/volcano1")!;
    const review = writes.findIndex((w) => w.path.endsWith("/review"));
    expect(writes.indexOf(put)).toBeLessThan(review);
    const doc = (put.body as { version: number; doc: { display_name: string; asl: { enabled: boolean; site_factors: Record<string, number> } } });
    expect(doc.version).toBe(7);
    expect(doc.doc.display_name).toBe("Volcano 1");
    expect(doc.doc.asl.enabled).toBe(true);
    expect(Object.keys(doc.doc.asl.site_factors)).toHaveLength(7);
    expect(writes[review]!.body).toMatchObject({ decision: "accepted" });

    const list = await screen.findByRole("list", { name: "Located events" });
    for (const box of within(list).getAllByRole("checkbox").slice(0, 2)) fireEvent.click(box);
    const run = screen.getByRole("button", { name: /Run calibration/ });
    await waitFor(() => expect(run.hasAttribute("disabled") || run.getAttribute("aria-disabled") === "true").toBe(false));
    fireEvent.click(run);
    await waitFor(() => expect(writes.find((w) => w.path === "/api/asl/v1/calibrations")?.body).toMatchObject({ volcano: "volcano1", events: ["ev-0", "ev-1"], lapse_factor: 2 }));
  });
});
