import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { alarmsApi, drillsBody } from "../test/fixtures";
import { DrillsPage } from "./DrillsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const [running, , failed] = drillsBody.drills;
let sent: { method: string; path: string; body: unknown }[];

function mount(body: object, mayRun = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const method = init?.method ?? "GET";
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({
          results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: mayRun || permission !== "alarms.drills.run" }))),
        });
      if (method !== "GET") {
        sent.push({ method, path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return u.pathname.endsWith("/schedule") ? json(drillsBody.schedule) : json(running, 201);
      }
      if (u.pathname === "/api/alarms/v1/drills") return json({ ...drillsBody, blocked: "", ...body });
      return alarmsApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  const shell = { app: { id: "alarms", basePath: "/alarms" }, user: { subject: "a@x.test", principal: "user:a@x.test" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter><DrillsPage /></MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sent = [];
  setLocale("en");
  setToken("test");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the drills page", () => {
  it("starts a drill only after the person confirms that people get a message", async () => {
    mount({ drills: [] });
    await screen.findByText("No drill has been run");
    fireEvent.click(screen.getByRole("button", { name: "Start a drill" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("The people on duty get a real message");
    expect(sent).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText(/Play an alarm from/), { target: { value: "lahar" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start a drill" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/api/alarms/v1/drills", body: { source: "lahar", severity: "critical", limit_minutes: 15 } }]));
  });

  it("shows how far a running drill came, and stops it", async () => {
    mount({ blocked: "a drill is already running" });
    const steps = within(await screen.findByRole("list", { name: "How far the test alarm came" })).getAllByRole("listitem");
    expect(steps).toHaveLength(5);
    expect(steps[3]!.textContent).toContain("delivered by Telegram");
    expect(steps[4]!.textContent).toContain("Waiting");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start a drill" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop the drill" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Stop the drill" }));
    await waitFor(() => expect(sent.map((s) => s.path)).toEqual([`/api/alarms/v1/drills/${running!.id}/stop`]));
  });

  it("says where a failed drill stopped and what to check", async () => {
    mount({ drills: [failed] });
    expect(await screen.findByText(/No message reached the people on duty/)).toBeTruthy();
    expect(screen.getByText("sms: number not in service")).toBeTruthy();
  });

  it("holds a drill back while a critical alarm is open", async () => {
    mount({ drills: [failed], blocked: "a critical alarm is open: Lahar" });
    expect(await screen.findByText("Drills wait while a critical alarm is open.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start a drill" }).disabled).toBe(true);
  });

  it("saves the schedule", async () => {
    mount({});
    fireEvent.click(await screen.findByRole("button", { name: "Change the schedule" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/^Every/), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toEqual([
      { method: "PUT", path: "/api/alarms/v1/drills/schedule", body: { enabled: true, source: "events", severity: "critical", limit_minutes: 15, every_weeks: 2, weekday: 2, time: "10:00", timezone: "UTC" } },
    ]));
  });

  it("offers no buttons to someone who may only read", async () => {
    mount({}, false);
    await screen.findByRole("list", { name: "How far the test alarm came" });
    for (const name of ["Start a drill", "Stop the drill", "Change the schedule"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });
});
