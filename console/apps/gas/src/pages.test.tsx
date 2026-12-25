import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import { gasApi } from "./test/fixtures";
import { CampaignPage } from "./campaigns/CampaignPage";
import { CampaignsPage } from "./campaigns/CampaignsPage";
import { DoasPage } from "./doas/DoasPage";
import { ImportPage, parseTraverse } from "./import/ImportPage";
import { MultigasPage } from "./multigas/MultigasPage";
import { OverviewPage } from "./overview/OverviewPage";
import { SettingsPage } from "./settings/SettingsPage";
import { TrendsPage } from "./trends/TrendsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["gas.data.read"];
const ANALYST = [...VIEWER, "gas.data.review", "gas.data.import", "gas.samples.update"];
const ADMIN = [...ANALYST, "gas.settings.update"];

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        return json({ error: "not in this test" }, 409);
      }
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      return gasApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*") {
  const shell = { app: { id: "gas", basePath: "/gas" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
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

describe("gas pages", () => {
  it("shows nothing but the refusal without the read right", async () => {
    stub([]);
    mount("/gas", <OverviewPage />);
    expect(await screen.findByText("You can't see gas data", undefined, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /plume from/i })).toBeNull();
  });

  it("leads with the plume drifting from the crater and the gas alarm", async () => {
    stub(VIEWER);
    mount("/gas", <OverviewPage />);
    expect(await screen.findByRole("img", { name: /plume from volcano 1 drifting/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Gas alarms now" })).toBeTruthy();
    expect(screen.getAllByText("Sample data").length).toBeGreaterThan(0);
  });

  it("draws the latest scan as a fan across the plume, review only for reviewers", async () => {
    stub(VIEWER);
    mount("/gas/doas", <DoasPage />);
    expect(await screen.findByRole("img", { name: /scan fan across the plume/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("img", { name: /column profile/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review quality" })).toBeNull();
  });

  it("draws a traverse under the plume", async () => {
    stub(VIEWER);
    mount("/gas/doas?tab=traverses", <DoasPage />);
    expect(await screen.findByRole("img", { name: /traverse under the plume/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /delete traverse/i })).toBeNull();
  });

  it("places MultiGAS stations in the plume and lists readings", async () => {
    stub(ANALYST);
    mount("/gas/multigas", <MultigasPage />);
    expect(await screen.findByRole("heading", { name: "Stations in the plume" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getAllByRole("img", { name: /CO₂\/SO₂ over time/i }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Latest readings" }));
    expect((await screen.findAllByRole("button", { name: "Review" })).length).toBeGreaterThan(0);
  });

  it("counts samples along the custody chain", async () => {
    stub(VIEWER);
    mount("/gas/campaigns", <CampaignsPage />);
    expect(await screen.findByRole("heading", { name: "Where the samples are" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href")?.includes("cp-sample-recent"))).toBe(true);
    expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
  });

  it("colours the fumarole field by this campaign's temperatures; custody for sample editors", async () => {
    stub(ANALYST);
    mount("/gas/campaigns/cp-sample-earlier", <CampaignPage />, "/gas/campaigns/:id");
    expect(await screen.findByRole("img", { name: /plan of 6 fumaroles/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("img", { name: /dry gas composition/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record custody" })).toBeTruthy();
  });

  it("hides sample actions from viewers", async () => {
    stub(VIEWER);
    mount("/gas/campaigns/cp-sample-recent", <CampaignPage />, "/gas/campaigns/:id");
    expect(await screen.findByRole("img", { name: /plan of 6 fumaroles/i }, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add sample" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record custody" })).toBeNull();
  });

  it("stacks gas beside seismicity on one axis, with a table view", async () => {
    stub(VIEWER);
    mount("/gas/trends", <TrendsPage />);
    const group = await screen.findByRole("group", { name: /the last 90 days/i }, { timeout: 8000 });
    expect(group).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show table" }));
    expect(screen.getByRole("columnheader", { name: "SO₂ flux" })).toBeTruthy();
  });

  it("checks an import before writing it", async () => {
    const { writes } = stub(ANALYST);
    mount("/gas/import", <ImportPage />);
    const text = await screen.findByLabelText("CSV text", undefined, { timeout: 8000 });
    fireEvent.change(text, { target: { value: "StartTime,Flux_[kg/s]\n2026-11-20T01:15:00Z,14" } });
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/gas/v1/import", body: { kind: "flux", dry_run: true, instrument_id: "doas-northwest" } });
  });

  it("refuses import to viewers", async () => {
    stub(VIEWER);
    mount("/gas/import", <ImportPage />);
    expect(await screen.findByText(/you can't import gas data/i, undefined, { timeout: 8000 })).toBeTruthy();
  });

  it("lets only settings editors change instruments", async () => {
    stub(ADMIN);
    mount("/gas/settings", <SettingsPage />);
    expect(await screen.findByRole("button", { name: "Add instrument" }, { timeout: 8000 })).toBeTruthy();
    cleanup();
    stub(ANALYST);
    mount("/gas/settings?tab=thresholds", <SettingsPage />);
    expect(await screen.findByLabelText("Flux watch (t/d)", undefined, { timeout: 8000 })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Save thresholds" })).toBeNull();
  });
});

describe("traverse files", () => {
  const t = ((k: string) => k) as never;
  it("reads positions, columns and times", () => {
    const p = parseTraverse(t, "time;lon;lat;column_ppmm\n2026-11-20T02:01:00Z;100.38;-7.59;12\n2026-11-20T02:00:00Z;100.39;-7.58;140");
    expect(p.points).toHaveLength(2);
    expect(p.from).toBe("2026-11-20T02:00:00.000Z");
    expect(p.error).toBeNull();
  });
  it("names a bad file", () => {
    expect(parseTraverse(t, "a,b\n1,2").error).toBe("traverseColumns");
    expect(parseTraverse(t, "lon,lat,column_ppmm\n1,x,3").error).toBe("traverseBadRow");
  });
});
