import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import recorded from "./test/recorded.json";
import { IDS, similarityApi, STREAMS } from "./test/fixtures";
import { FamiliesPage } from "./families/FamiliesPage";
import { FamilyPage } from "./families/FamilyPage";
import { RunPage } from "./templates/RunPage";
import { TemplatesPage } from "./templates/TemplatesPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["similarity.families.read"];
const REVIEWER = [...VIEWER, "similarity.families.update", "similarity.templates.update"];

function stub(allowed: string[], override: (path: string) => unknown = () => undefined) {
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
      if (u.pathname === "/api/fdsnws/v1/streams") return json({ streams: STREAMS });
      const o = override(u.pathname);
      if (o !== undefined) return json(o);
      return similarityApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*") {
  const shell = { app: { id: "similarity", basePath: "/similarity" }, user: { subject: "r@kaldera.local", principal: "user:r@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("similarity pages", () => {
  it("shows only the refusal without the read right", async () => {
    stub([]);
    mount("/similarity", <FamiliesPage />);
    expect(await screen.findByText("You can't see repeating events", undefined, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("list", { name: /families/ })).toBeNull();
  });

  it("leads with the rate alarms, then a timeline row per family", async () => {
    stub(VIEWER);
    mount("/similarity", <FamiliesPage />);
    expect(await screen.findByText("Summit VT A is speeding up", undefined, { timeout: 8000 })).toBeTruthy();
    const rows = screen.getByRole("list", { name: "3 families" });
    expect(within(rows).getAllByRole("listitem")).toHaveLength(3);
    expect(within(rows).getByRole("img", { name: /^Summit VT A: 5 events and 3 further detections, mean CC 0\.99/ })).toBeTruthy();
    expect(screen.getByText(/Single linkage: two events are linked/)).toBeTruthy();
  });

  it("draws a family's aligned waveforms, its CC matrix and its rate beside RSAM", async () => {
    stub(VIEWER);
    mount(`/similarity/families/${IDS.families[0]}`, <FamilyPage />, "/similarity/families/:id");
    expect(await screen.findByRole("img", { name: /5 windows at XX\.ST01 aligned on the master/ }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /Network CC between 5 events in time order, mean 0\.99; 0 pairs below/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^5 member events and 3 further detections per hour/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^RSAM up to/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Make template" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("lets a reviewer make a template from the family", async () => {
    const { writes } = stub(REVIEWER);
    mount(`/similarity/families/${IDS.families[0]}`, <FamilyPage />, "/similarity/families/:id");
    const make = await screen.findByRole("button", { name: "Make template" }, { timeout: 8000 });
    await waitFor(() => expect(make.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(make);
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: "/api/similarity/v1/templates", body: { family_id: IDS.families[0], name: "Summit VT A stack" } }]));
  });

  it("lists templates and runs, and a run's detections on the continuous record", async () => {
    stub(VIEWER);
    mount("/similarity/matching", <TemplatesPage />);
    expect(await screen.findByRole("switch", { name: "Family A stack" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText(/8 found/)).toBeTruthy();
    cleanup();
    stub(VIEWER);
    mount(`/similarity/runs/${IDS.run}`, <RunPage />, "/similarity/runs/:id");
    expect(await screen.findByRole("img", { name: /Continuous record at XX\.ST01 with 8 detections marked/ }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /Stacked network CC against the threshold 0\.\d+, with 8 detections/ })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Detections (8)" })).toBeTruthy();
  });

  it("lets a reviewer remove a finished run's posted events", async () => {
    const base = (recorded as Record<string, unknown>)[`/v1/runs/${IDS.run}`] as { detections: { outcome: string; event_id: string | null }[] };
    const posted = { ...base, post: true, detections: base.detections.map((d, i) => ({ ...d, outcome: i < 5 ? "created" : "matched", event_id: `ev-${i}` })) };
    const { writes } = stub([...REVIEWER, "similarity.detections.retract"], (p) => (p === `/api/similarity/v1/runs/${IDS.run}` ? posted : undefined));
    mount(`/similarity/runs/${IDS.run}`, <RunPage />, "/similarity/runs/:id");
    fireEvent.click(await screen.findByRole("button", { name: "Remove posted events (5)" }, { timeout: 8000 }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("img", { name: "5 of 5 posted detections chosen, by network CC" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove up to 5" }));
    await waitFor(() => expect(writes).toEqual([{ method: "POST", path: `/api/similarity/v1/runs/${IDS.run}/retract`, body: {} }]));
  });
});
