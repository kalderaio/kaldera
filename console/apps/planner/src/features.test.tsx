import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setToken } from "@openkaldera/sdk";
import { MaintenancePanel } from "@openkaldera/registry";
import { PlanPage } from "./plans/PlanPage";
import { SchedulePage } from "./maintenance/SchedulePage";
import { TodayPage } from "./today/TodayPage";

// These talk to the service through fetch, as in the browser: each test answers the routes it needs.
const json = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
type Handler = (url: URL, init: RequestInit | undefined) => Response | undefined;
let calls: { method: string; path: string; body: unknown }[] = [];

function stub(handler: Handler, allowed: (p: string) => boolean = () => true) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      calls.push({ method: init?.method ?? "GET", path: u.pathname + u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed(permission) }))) });
      if (u.pathname === "/api/device/v1/stations/status") return json({ stations: [], checked_at: new Date().toISOString() });
      if (u.pathname === "/api/registry/v1/network") return json(NETWORK);
      return handler(u, init) ?? json({ error: "not found" }, 404);
    }),
  );
}

const NETWORK = {
  organization: { id: "o", display_name: "O" }, units: [], volcanoes: [], networks: [], instruments: [{ id: "ins-batt", site_id: "site-st01", kind: "battery", model: "24 V monitor", serial: "1", placement: { kind: "geo", lon: 1, lat: 1 } }],
  sites: [{ id: "site-st01", kind: "station", code: "ST01", display_name: "Summit west", roles: [], monitors: [], disciplines: [], placement: { kind: "geo", lon: 1, lat: 1 }, classification: "internal" }],
  sensor_channels: [], links: [], assets: [], acquisitions: [], events: [], attachments: [], datasets: [], manual_observations: [],
};

const PLAN = {
  id: "p1", title: "Summit campaign", kind: "gnss", status: "in_progress", objectives: "x", start: "2026-12-01", end: "2026-12-20", team: [], stations: [], equipment: [], risks: [], reviews: [],
  progress: { tasks: 0, done: 0, overdue: 0, estimate_hours: 0, logged_hours: 0 }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z",
};
const DOC = { id: "d1", plan_id: "p1", title: "Briefing", body: "## Routine\nLeave at **05:00**.", version: 3, pinned: false, revisions: [], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", updated_by: "admin@kaldera.local" };

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

function mount(path: string, routes: [string, ReactNode][]) {
  const notify = vi.fn();
  const shell = { app: { id: "planner", basePath: "/planner" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {routes.map(([p, el]) => (
              <Route key={p} path={p} element={el} />
            ))}
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return { notify };
}

beforeEach(() => setToken("test"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const base = (u: URL) => u.pathname.replace("/api/planner/v1", "");

describe("plan pages", () => {
  it("renders the page's Markdown and saves an edit against the version it started from", async () => {
    stub((u, init) => {
      const p = base(u);
      if (p === "/plans/p1") return json(PLAN);
      if (p === "/plans/p1/docs") return json({ docs: [DOC] });
      if (p === "/plans/p1/docs/d1" && init?.method === "PATCH") return json({ ...DOC, ...JSON.parse(String(init.body)), version: 4 });
      if (p === "/plans/p1/docs/d1") return json(DOC);
      if (p === "/people" || p === "/notifications" || p === "/tasks") return json({ people: [], notifications: [], unread: 0, tasks: [] });
      return undefined;
    });
    const { notify } = mount("/planner/plans/p1?tab=docs", [["/planner/plans/:id", <PlanPage />]]);
    expect(await screen.findByRole("heading", { name: "Routine" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("article")).getByRole("button", { name: "Edit" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Page" }), { target: { value: "## Routine\nLeave at 04:30." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success", header: "Page saved" })));
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ version: 3, body: "## Routine\nLeave at 04:30." });
  });

  it("when someone else saved first, offers their version or keeping one's own", async () => {
    stub((u, init) => {
      const p = base(u);
      if (p === "/plans/p1") return json(PLAN);
      if (p === "/plans/p1/docs") return json({ docs: [DOC] });
      if (p === "/plans/p1/docs/d1" && init?.method === "PATCH") return json({ error: "someone saved this page since you opened it" }, 409);
      if (p === "/plans/p1/docs/d1") return json({ ...DOC, version: calls.some((c) => c.method === "PATCH") ? 5 : 3, updated_by: "ayu@example.org" });
      return json({ people: [], notifications: [], unread: 0, tasks: [] });
    });
    mount("/planner/plans/p1?tab=docs", [["/planner/plans/:id", <PlanPage />]]);
    fireEvent.click(within(await screen.findByRole("article")).getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/saved version 5 while you were editing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH").at(-1)?.body).toMatchObject({ version: 5 }));
  });
});

describe("maintenance and the registry", () => {
  const SCHEDULE = {
    id: "ms1", station: "ST01", site_id: "site-st01", asset_id: "ins-batt", title: "Power check", every: 1, unit: "month", checklist: ["Voltage"], default_assignee: "", estimate_hours: 2,
    auto_open_days: 7, work_type: "inspection", last_done: "2026-10-01", next_due: "2026-11-01", state: "overdue", open_task_id: "",
    log: [{ id: "l1", day: "2026-10-01", by: "ana@example.org", at: "2026-10-01T10:00:00Z", due: null, on_time: true, results: [], task_id: "", registry_status: "recorded", registry_event_id: "evt-1" }],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z",
  };

  it("shows where the work is, links into the other apps, and records a visit into the registry", async () => {
    stub((u, init) => {
      const p = base(u);
      if (p === "/maintenance/ms1/done") return json({ ...SCHEDULE, log: [{ ...SCHEDULE.log[0], id: "l2", registry_status: "forbidden" }, ...SCHEDULE.log] });
      if (p === "/maintenance/ms1") return json(SCHEDULE);
      void init;
      return json({ people: [], notifications: [], unread: 0, tasks: [] });
    });
    const { notify } = mount("/planner/maintenance/ms1", [["/planner/maintenance/:id", <SchedulePage />]]);
    expect(await screen.findByText("In the equipment record")).toBeTruthy();
    expect((await screen.findByRole("link", { name: /ST01/ })).getAttribute("href")).toBe("/stations/ST01");
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: /maintenance record of/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Record visit" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "warning", content: expect.stringMatching(/may not write/) })));
    expect(calls.find((c) => c.path.endsWith("/done"))?.body).toMatchObject({ record_in_registry: true });
  });

  it("the asset and station pages show the Planner's maintenance only to those who may read it", async () => {
    stub((u) => (base(u) === "/maintenance" ? json({ schedules: [SCHEDULE] }) : base(u) === "/tasks" ? json({ tasks: [{ id: "t1", title: "Swap the battery", status: "todo", due: "2026-12-10" }] }) : undefined));
    mount("/a", [["/a", <MaintenancePanel asset="ins-batt" />]]);
    expect(await screen.findByRole("link", { name: "Power check" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Swap the battery" }).getAttribute("href")).toBe("/planner/tasks/t1");
    expect(calls.some((c) => c.path.startsWith("/api/planner/v1/maintenance?asset=ins-batt"))).toBe(true);
    cleanup();
    stub(() => undefined, () => false);
    mount("/a", [["/a", <MaintenancePanel asset="ins-batt" />]]);
    await waitFor(() => expect(calls.some((c) => c.path.startsWith("/api/iam/v1/me/permissions"))).toBe(true));
    expect(screen.queryByText("Maintenance")).toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/planner"))).toBe(false);
  });
});

describe("command palette", () => {
  it("opens with '.', finds a task by part of its title and goes to it", async () => {
    stub((u) => {
      const p = base(u);
      if (p === "/tasks") return json({ tasks: [{ id: "t9", title: "Re-aim the crater camera", kind: "repair", status: "todo", priority: "normal", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" }] });
      if (p === "/plans") return json({ plans: [] });
      if (p === "/maintenance") return json({ schedules: [] });
      return json({ people: [], notifications: [], unread: 0, views: [] });
    });
    mount("/planner", [["/planner", <TodayPage />]]);
    await screen.findByRole("heading", { level: 1 });
    fireEvent.keyDown(document, { key: "." });
    const box = await screen.findByRole("combobox", { name: "Planner commands" });
    fireEvent.change(box, { target: { value: "crater" } });
    expect(await screen.findByRole("option", { name: /Re-aim the crater camera/ })).toBeTruthy();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    const active = box.getAttribute("aria-activedescendant");
    expect(active).toBe("planner-palette-t:t9");
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/planner/tasks/t9"));
  });
});
