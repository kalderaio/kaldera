import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import { thermalApi, THERMAL_SID } from "./test/fixtures";
import { CameraPage } from "./camera/CameraPage";
import { parsePoints, validate } from "./camera/RoiEditor";
import { HotspotsPage } from "./hotspots/HotspotsPage";
import { ImportPage } from "./import/ImportPage";
import { OverviewPage } from "./overview/OverviewPage";
import { SettingsPage } from "./settings/SettingsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["thermal.data.read"];
const ANALYST = [...VIEWER, "thermal.cameras.update", "thermal.hotspots.import", "thermal.insar.import"];
const ADMIN = [...ANALYST, "thermal.settings.update"];
const CAM = `/thermal/cameras/${encodeURIComponent(THERMAL_SID)}`;

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown; type: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const raw = init.body;
        writes.push({ method: init.method, path: decodeURIComponent(u.pathname) + u.search, body: typeof raw === "string" ? JSON.parse(raw) : raw, type: new Headers(init.headers).get("Content-Type") });
        return json({ error: "not in this test" }, 409);
      }
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      return thermalApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*") {
  const shell = { app: { id: "thermal", basePath: "/thermal" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={el} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("thermal pages", () => {
  it("shows nothing but the refusal without the read right", async () => {
    stub([]);
    mount("/thermal", <OverviewPage />);
    expect(await screen.findByText("You can't see thermal data", undefined, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /thermal frame/i })).toBeNull();
  });

  it("leads with the alarms, the camera frame with its regions, and the hotspot map", async () => {
    stub(VIEWER);
    mount("/thermal", <OverviewPage />);
    expect(await screen.findByRole("img", { name: /thermal frame from crater rim thermal\. regions: lava dome 3\d\d °C/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Thermal alarms now" })).toBeTruthy();
    expect(screen.getByText("Region over its threshold")).toBeTruthy();
    expect(await screen.findByRole("img", { name: /map around volcano 1: \d+ hotspots/i }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /radiative power over \d+ days/i })).toBeTruthy();
    expect(screen.getAllByRole("img", { name: /lava dome over the last 24 hours/i }).length).toBe(1);
  });

  it("charts every region against its baseline and opens a frame from the strip", async () => {
    stub(VIEWER);
    mount(CAM, <CameraPage />, "/thermal/cameras/:sid");
    expect(await screen.findByRole("img", { name: /lava dome: \d+ readings/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("img", { name: /whole frame: \d+ readings/i })).toBeTruthy();
    const frames = screen.getAllByRole("button", { name: /^frame of/i });
    fireEvent.click(frames[0]!);
    expect(screen.getByRole("heading", { name: /frame of .* utc/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit regions" })).toBeNull();
  });

  it("draws a new region on the frame and saves it on the version it was made on", async () => {
    const { writes } = stub(ANALYST);
    mount(CAM, <CameraPage />, "/thermal/cameras/:sid");
    fireEvent.click(await screen.findByRole("button", { name: "Edit regions" }, { timeout: 8000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Add region" }, { timeout: 8000 }));
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "North vent" } });
    fireEvent.change(screen.getByLabelText("Corners"), { target: { value: "0.7 0.1, 0.8 0.1, 0.75 0.2" } });
    fireEvent.click(screen.getByRole("button", { name: "Finish outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Save regions" }));
    await waitFor(() => expect(writes.length).toBe(1));
    const w = writes[0]!;
    expect(w.method).toBe("PUT");
    expect(w.path).toBe(`/api/thermal/v1/cameras/${THERMAL_SID}/settings`);
    const body = w.body as { version: number; doc: { label: string; rois: { id: string; polygon: number[][] }[] } };
    expect(body.version).toBe(1);
    expect(body.doc.label).toBe("Crater rim thermal");
    expect(body.doc.rois.map((r) => r.id)).toEqual(["dome", "slope", "north-vent"]);
    expect(body.doc.rois[2]!.polygon).toEqual([[0.7, 0.1], [0.8, 0.1], [0.75, 0.2]]);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("lists hotspots with the radiative power and the imports", async () => {
    stub(ANALYST);
    mount("/thermal/hotspots", <HotspotsPage />);
    expect(await screen.findByRole("img", { name: /map around volcano 1/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("table", { name: /\d+ hotspots/i })).toBeTruthy();
    expect(await screen.findByText("firms_viirs.csv")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Import a FIRMS file" })).toBeTruthy();
  });

  it("checks a FIRMS file before importing it, sending the file itself", async () => {
    const { writes } = stub(ANALYST);
    mount("/thermal/import", <ImportPage />);
    const input = await screen.findByLabelText("File", undefined, { timeout: 8000 });
    const file = new File(["latitude,longitude\n-7.54,100.44\n"], "firms.csv", { type: "text/csv" });
    fireEvent.change(input, { target: { files: [file] } });
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/thermal/v1/hotspots/import?filename=firms.csv&dry_run=true", type: "text/csv" });
    expect(writes[0]!.body).toBe(file);
  });

  it("refuses import to viewers", async () => {
    stub(VIEWER);
    mount("/thermal/import", <ImportPage />);
    expect(await screen.findByText(/you can't import hotspots/i, undefined, { timeout: 8000 })).toBeTruthy();
  });

  it("lets only settings editors change a volcano's tuning", async () => {
    stub(ADMIN);
    mount("/thermal/settings", <SettingsPage />);
    expect(await screen.findByLabelText("Radius (km)", undefined, { timeout: 8000 })).toHaveProperty("disabled", false);
    cleanup();
    stub(ANALYST);
    mount("/thermal/settings", <SettingsPage />);
    expect(await screen.findByLabelText("Radius (km)", undefined, { timeout: 8000 })).toHaveProperty("disabled", true);
    expect(screen.getByText(/you can read these settings/i)).toBeTruthy();
  });
});

describe("region outlines", () => {
  it("reads corners as fractions of the frame", () => {
    expect(parsePoints("0.1 0.2, 0.3 0.4")).toEqual([[0.1, 0.2], [0.3, 0.4]]);
    expect(parsePoints("0.1 0.2, 1.3 0.4")).toBeNull();
    expect(parsePoints("0.1")).toBeNull();
  });
  it("names what is wrong with a set of regions", () => {
    const r = { id: "a", label: "", kind: "other" as const, polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], metric: "max" as const, threshold_c: null };
    expect(validate([r])).toBeNull();
    expect(validate([r, r])).toBe("dupId");
    expect(validate([{ ...r, id: "frame" }])).toBe("badId");
    expect(validate([{ ...r, polygon: [] }])).toBe("fewPoints");
  });
});
