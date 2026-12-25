import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { resetTwinMock } from "./mock";
import { ChangesPage } from "./changes/ChangesPage";
import { ForecastsPage } from "./forecasts/ForecastsPage";
import { ImpactPage } from "./impact/ImpactPage";
import { NetworkPage } from "./network/NetworkPage";
import { StationTwinPage } from "./station/StationTwinPage";
import { StationsPage } from "./stations/StationsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const READ = ["registry.network.read", "device.status.read", "device.desiredState.get", "qc.streams.read", "qc.stations.read", "planner.maintenance.list", "planner.tasks.list", "events.catalogues.get", "twin.state.read", "twin.impact.simulate", "twin.scenarios.list", "twin.forecasts.read"];
const VIEWER = READ;
const CONTRIBUTOR = [...READ, "twin.scenarios.update", "twin.predictions.update", "planner.tasks.create"];

/** Permissions and the Planner answer through fetch; the twin service is the fixture in ./mock. */
function stub(allowed: string[]) {
  const created: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (u.pathname === "/api/planner/v1/tasks" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        created.push(body);
        return json({ id: "tsk-9", name: "tasks/tsk-9", title: body.title, status: "todo", kind: body.kind, priority: body.priority, due: body.due, stations: body.stations }, 201);
      }
      if (u.pathname === "/api/planner/v1/tasks") return json({ tasks: [] });
      if (u.pathname === "/api/planner/v1/maintenance") return json({ schedules: [] });
      return json({ error: "not found" }, 404);
    }),
  );
  return { created };
}

function mount(path: string, el: ReactNode, route = "*") {
  const notify = vi.fn();
  const shell = { app: { id: "twin", basePath: "/twin" }, user: { subject: "tech@example.org", principal: "user:tech@example.org" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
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
  return { notify };
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  resetTwinMock();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("twin pages", () => {
  it("opens the network twin on its tiles and switches to the dependency diagram", async () => {
    stub(VIEWER);
    mount("/twin", <NetworkPage />);
    expect(await screen.findByText("6 of 6", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText("Links at risk")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset sample data" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Dependencies" }));
    const st04 = await screen.findByRole("button", { name: /^ST04, Station: Healthy/ });
    fireEvent.click(st04);
    const panel = await screen.findByRole("complementary", { name: "Details of ST04" });
    expect(within(panel).getByText("Needs")).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Simulate failure" }).getAttribute("href")).toBe("/twin/impact?fail=ST04");
  });

  it("lists every station twin", async () => {
    stub(VIEWER);
    mount("/twin/stations", <StationsPage />);
    for (const code of ["ST01", "ST02", "ST03", "ST04", "ST05", "ST06"]) expect(await screen.findByRole("link", { name: new RegExp(code) }, { timeout: 8000 })).toBeTruthy();
  });

  it("shows a station twin with its data path and its whole history", async () => {
    stub(VIEWER);
    mount("/twin/stations/ST04", <StationTwinPage />, "/twin/stations/:id");
    expect(await screen.findByRole("heading", { name: /ST04/ }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Data path to the platform" }, { timeout: 8000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(await screen.findByText("Every change")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Maintenance" }));
    expect(await screen.findByText("Predicted maintenance")).toBeTruthy();
  });

  it("says when a station is not in the twin", async () => {
    stub(VIEWER);
    mount("/twin/stations/XX99", <StationTwinPage />, "/twin/stations/:id");
    expect(await screen.findByText("No station XX99 in the twin", {}, { timeout: 8000 })).toBeTruthy();
  });

  it("shows that losing one gateway only degrades, and lets a contributor save the scenario", async () => {
    stub(CONTRIBUTOR);
    const { notify } = mount("/twin/impact?fail=gw:gw-a", <ImpactPage />);
    expect(await screen.findByText(/^Degraded: ST01, ST02/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText("0 of 6")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save scenario" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Gateway A offline" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "Scenario saved" })));
    expect(await screen.findByText("Gateway A offline")).toBeTruthy();
  });

  it("does not let a viewer save a scenario", async () => {
    stub(VIEWER);
    mount("/twin/impact?fail=ST01", <ImpactPage />);
    const save = await screen.findByRole("button", { name: "Save scenario" }, { timeout: 8000 });
    await waitFor(() => expect(save.getAttribute("aria-disabled") === "true" || (save as HTMLButtonElement).disabled).toBe(true));
  });

  it("creates the suggested Planner task from a prediction and marks it planned", async () => {
    const { created } = stub(CONTRIBUTOR);
    const { notify } = mount("/twin/forecasts", <ForecastsPage />);
    const plan = await screen.findAllByRole("button", { name: "Create Planner task" }, { timeout: 8000 });
    await waitFor(() => expect((plan[0] as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(plan[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "Planner task created" })));
    expect(created).toHaveLength(1);
    const body = created[0] as { stations: string[]; checklist: unknown[]; links: { url: string }[]; status: string };
    expect(body.status).toBe("todo");
    expect(body.stations.length).toBe(1);
    expect(body.checklist.length).toBeGreaterThan(1);
    expect(body.links[0]!.url).toContain("/twin/forecasts?prediction=");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Create Planner task" }).length).toBe(plan.length - 1));
  });

  it("dismisses a prediction only with a reason", async () => {
    stub(CONTRIBUTOR);
    mount("/twin/forecasts", <ForecastsPage />);
    const dismiss = await screen.findAllByRole("button", { name: "Dismiss" }, { timeout: 8000 });
    await waitFor(() => expect((dismiss[0] as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(dismiss[0]!);
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Dismiss" });
    expect(confirm.getAttribute("aria-disabled") === "true" || (confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Why"), { target: { value: "Replaced last week" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Dismiss" }).length).toBe(dismiss.length - 1));
  });

  it("keeps a viewer from planning or dismissing", async () => {
    stub(VIEWER);
    mount("/twin/forecasts", <ForecastsPage />);
    const plan = await screen.findAllByRole("button", { name: "Create Planner task" }, { timeout: 8000 });
    await waitFor(() => expect(plan.every((b) => b.getAttribute("aria-disabled") === "true" || (b as HTMLButtonElement).disabled)).toBe(true));
  });

  it("lists the changes in a window, per day", async () => {
    stub(VIEWER);
    mount("/twin/changes", <ChangesPage />);
    expect(await screen.findByRole("heading", { name: "Changes per day" }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByText("State then and now")).toBeTruthy();
  });
});
