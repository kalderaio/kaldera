import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import { laharApi } from "./test/fixtures";
import { AlarmsPage } from "./alarms/AlarmsPage";
import { FlowEventPage } from "./flow/FlowEventPage";
import { OverviewPage } from "./overview/OverviewPage";
import { RainPage } from "./rain/RainPage";
import { SettingsPage } from "./settings/SettingsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["lahar.status.read"];
const ANALYST = [...VIEWER, "lahar.alarms.acknowledge", "lahar.warnings.record", "lahar.detections.review", "lahar.lahars.update"];
const ADMIN = [...ANALYST, "lahar.settings.update", "broadcast.messages.create", "broadcast.templates.list", "broadcast.contacts.list", "broadcast.messages.list"];

const HAZARDS = "/api/events/v1/hazard-zones/volcano1";

function stub(allowed: string[], zones: () => Response = () => json({ error: "not found" }, 404)) {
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
      if (u.pathname === HAZARDS) return zones();
      if (u.pathname === "/api/broadcast/v1/templates") return json({ templates: [] });
      if (u.pathname === "/api/broadcast/v1/groups") return json({ groups: [] });
      return laharApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*") {
  const shell = { app: { id: "lahar", basePath: "/lahar" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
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

describe("lahar pages", () => {
  it("draws each river from summit to plain, worst first", async () => {
    stub(VIEWER);
    vi.stubGlobal("ResizeObserver", undefined);
    mount("/lahar", <OverviewPage />);
    const lines = await screen.findAllByRole("img", { name: /channel from the summit/i }, { timeout: 8000 });
    expect(lines.length).toBe(5);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /acknowledge/i })).toBeNull();
  });

  it("leads the rain view with catchments and filling gauges", async () => {
    stub(VIEWER);
    mount("/lahar/rain", <RainPage />);
    const gauges = await screen.findByRole("list", { name: /rain gauges, highest first/i }, { timeout: 8000 });
    expect(within(gauges).getAllByRole("listitem").length).toBe(7);
    expect(screen.getByRole("group", { name: /catchments shaded by storm rain/i })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "24 h" }));
    await screen.findByRole("group", { name: /catchments shaded by 24 h rain/i });
  });

  it("draws the hazard zones on both maps, and says so when they cannot be read", async () => {
    const box = [[100, -8], [101, -8], [101, -7], [100, -7], [100, -8]];
    const zones = () => json({ scope: "volcano1", version: 1, updated_by: "r@x", updated_at: "2026-01-15T00:00:00Z", doc: { title: "Map", source: "Survey", issued: "2026-01-15", zones: [{ name: "Zone III", meaning: "", color: "#c62828", areas: [[box]] }] } });
    const drawn = () => document.querySelectorAll("[data-hazard-zone]").length;
    stub(VIEWER, zones);
    mount("/lahar", <OverviewPage />);
    const toggle = await screen.findByRole("button", { name: "Hazard zones" }, { timeout: 8000 });
    expect(drawn()).toBe(1);
    expect(screen.getAllByRole("img", { name: /, Zone III$/ }).length).toBeGreaterThan(0);
    fireEvent.click(toggle);
    expect(drawn()).toBe(0);
    expect(screen.queryByRole("img", { name: /Zone III/ })).toBeNull();
    cleanup();
    mount("/lahar/rain", <RainPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Hazard zones" }, { timeout: 8000 }));
    expect(drawn()).toBe(1);
    cleanup();
    stub(VIEWER, () => json({ error: "down" }, 500));
    mount("/lahar", <OverviewPage />);
    expect(await screen.findByText("The hazard zones could not be loaded.", undefined, { timeout: 8000 })).toBeTruthy();
  });

  it("asks for a note before acknowledging and sends it", async () => {
    const { writes } = stub(ANALYST);
    mount("/lahar/alarms", <AlarmsPage />);
    const buttons = await screen.findAllByRole("button", { name: "Acknowledge" }, { timeout: 8000 });
    fireEvent.click(buttons[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Acknowledge" }));
    expect(await within(dialog).findByText("Write a note.")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Checking the cameras" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: "/api/lahar/v1/alarms/gamma/acknowledge", body: { note: "Checking the cameras" } }]));
    expect(screen.queryByRole("button", { name: /send lahar warning/i })).toBeNull();
  });

  it("rejects a detection only with a reason", async () => {
    const { writes } = stub(ANALYST);
    mount("/lahar/flow/events/fe-gamma-now", <FlowEventPage />, "/lahar/flow/events/:id");
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }, { timeout: 8000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(await within(dialog).findByText("Give a reason.")).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Excavator in the channel" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(writes[0]).toMatchObject({ method: "POST", path: "/api/lahar/v1/flow-events/fe-gamma-now/reject", body: { note: "Excavator in the channel" } }));
  });

  it("shows settings read-only to a viewer and editable to an administrator", async () => {
    stub(VIEWER);
    mount("/lahar/settings", <SettingsPage />);
    expect(await screen.findByText("You cannot change settings", undefined, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add river" })).toBeNull();
    cleanup();
    stub(ADMIN);
    mount("/lahar/settings", <SettingsPage />);
    expect(await screen.findByRole("button", { name: "Add river" }, { timeout: 8000 })).toBeTruthy();
  });

  it("locks the app for someone without lahar access", async () => {
    stub([]);
    mount("/lahar", <OverviewPage />);
    expect(await screen.findByText("No access to Lahar & rain", undefined, { timeout: 8000 })).toBeTruthy();
  });
});
