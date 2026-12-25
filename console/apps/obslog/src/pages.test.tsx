import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { EntryPage } from "./log/EntryPage";
import { LogPage } from "./log/LogPage";
import { OverviewPage } from "./log/OverviewPage";
import { ShiftPage } from "./log/ShiftPage";
import { PrintPage } from "./reports/PrintPage";
import { ReportPage } from "./reports/ReportPage";
import { ReportsPage } from "./reports/ReportsPage";
import { SettingsPage } from "./settings/SettingsPage";
import { Frame } from "./shared/Frame";
import { DRAFT_REPORT, obslogApi, obslogData, SIGNED_REPORT, SIGNED_SHIFT } from "./test/fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["obslog.log.read", "obslog.reports.read"];
const OBSERVER = [...VIEWER, "obslog.log.write", "obslog.reports.write", "dataapi.segments.read"];
const REVIEWER = [...OBSERVER, "obslog.posts.update", "obslog.reports.sign", "obslog.reports.publish", "broadcast.contacts.list"];

function stub(allowed: string[], data = obslogData()) {
  const writes: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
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
      if (u.pathname === "/api/broadcast/v1/groups") return json({ groups: [{ id: "grp-1", display_name: "Sample group", member_count: 3 }] });
      if (u.pathname.startsWith("/api/data/")) return json({ streams: [] });
      return obslogApi(u.pathname + u.search, data) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*", subject = "admin@kaldera.local") {
  const shell = { app: { id: "obslog", basePath: "/obslog" }, user: { subject, principal: `user:${subject}` }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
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

const labels = () => screen.getAllByRole("img").map((i) => i.getAttribute("aria-label") ?? "").join(" | ");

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

describe("obslog pages", () => {
  it("draws each post as its view of the volcano, and lets a viewer only look", async () => {
    stub(VIEWER);
    mount("/obslog", <OverviewPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "Observation posts" }, { timeout: 8000 })).toBeTruthy();
    await waitFor(() => expect(labels()).toMatch(/Seen from Sample post N \(example\), looking south/));
    expect(screen.queryByRole("link", { name: /Add observation/ })).toBeNull();
    cleanup();
    mount("/obslog/log/new", <Frame need="obslog.log.write"><EntryPage /></Frame>);
    expect(await screen.findByText("You cannot see this page")).toBeTruthy();
  });

  it("redraws the post's view as the observation is filled, and sends what was chosen", async () => {
    const { writes } = stub(OBSERVER);
    const post = obslogData().posts.find((p) => p.display_name.includes(" N "))!;
    mount(`/obslog/log/new?post=${post.id}`, <EntryPage />);
    await screen.findByRole("heading", { name: "New observation" }, { timeout: 8000 });
    fireEvent.click(screen.getByLabelText("Plume seen"));
    fireEvent.click(await screen.findByLabelText("Grey"));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Height above the summit" }), { target: { value: "800" } });
    fireEvent.click(screen.getByLabelText("south-west", { selector: "input" }));
    await waitFor(() => expect(labels()).toMatch(/Plume 800 m above the summit drifting south-west/));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(labels()).toMatch(/1 × Avalanche toward the south-west/));
    fireEvent.click(screen.getByRole("button", { name: "Save observation" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]!.path).toBe("/api/obslog/v1/entries");
    expect(writes[0]!.body).toMatchObject({ post_id: post.id, plume: { observed: true, colour: "grey", height_m: 800, drift: "SW" }, activity: [{ kind: "avalanche", direction: "SW" }] });
  });

  it("shows a signed shift as locked, without signing or editing", async () => {
    stub(OBSERVER);
    mount(`/obslog/shifts/${SIGNED_SHIFT}`, <ShiftPage />, "/obslog/shifts/:id");
    expect(await screen.findByText(/Signed by sample.observer@example.org/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign shift" })).toBeNull();
    cleanup();
    mount("/obslog/log", <LogPage />);
    expect(await screen.findByText("Last 7 days", {}, { timeout: 8000 })).toBeTruthy();
  });

  it("leads a report with the period strip and holds the two-person rule", async () => {
    const data = obslogData();
    const draft = data.reports.find((r) => r.id === DRAFT_REPORT)!;
    Object.assign(draft, { status: "submitted", narrative: "Sample.", created_by: "reviewer@example.org", submitted_by: "reviewer@example.org", period_end: new Date(Date.now() - 60_000).toISOString() });
    stub(REVIEWER, data);
    mount(`/obslog/reports/${DRAFT_REPORT}`, <ReportPage />, "/obslog/reports/:id", "reviewer@example.org");
    expect(await screen.findByRole("list", { name: "The period at a glance" }, { timeout: 8000 })).toBeTruthy();
    const sign = await screen.findByRole("button", { name: "Sign" });
    await waitFor(() => expect(sign.getAttribute("aria-disabled")).toBe("true"));
    cleanup();
    stub(REVIEWER, data);
    mount(`/obslog/reports/${DRAFT_REPORT}`, <ReportPage />, "/obslog/reports/:id", "someone.else@example.org");
    const other = await screen.findByRole("button", { name: "Sign" }, { timeout: 8000 });
    await waitFor(() => expect(other.getAttribute("aria-disabled")).toBeNull());
  });

  it("offers publishing and correction of a signed report only to those allowed", async () => {
    stub(VIEWER);
    mount(`/obslog/reports/${SIGNED_REPORT}`, <ReportPage />, "/obslog/reports/:id");
    expect(await screen.findByText(/Signed: it can no longer change/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    cleanup();
    stub(REVIEWER);
    mount(`/obslog/reports/${SIGNED_REPORT}`, <ReportPage />, "/obslog/reports/:id");
    expect(await screen.findByRole("button", { name: "Publish" }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Correct" })).toBeTruthy();
    cleanup();
    mount(`/obslog/reports/${SIGNED_REPORT}/print`, <PrintPage />, "/obslog/reports/:id/print");
    expect(await screen.findByText("Prepared by", {}, { timeout: 8000 })).toBeTruthy();
  });

  it("lists reports with their coverage, and settings with the posts plan", async () => {
    stub(REVIEWER);
    mount("/obslog/reports", <ReportsPage />);
    expect(await screen.findByText(/Daily reports, last 28 days/, {}, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("link", { name: /: Signed$/ })).toBeTruthy();
    cleanup();
    mount("/obslog/settings", <SettingsPage />);
    expect(await screen.findByRole("img", { name: /Plan of 3 posts/ }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByText("Sample group (3)")).toBeTruthy();
  });
});
