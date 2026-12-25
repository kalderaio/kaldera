import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { EntryPage } from "./log/EntryPage";
import { entryFromDraft } from "./log/assistantDraft";
import { ReportPage } from "./reports/ReportPage";
import { ReportsPage } from "./reports/ReportsPage";
import { startFromDraft, textFromDraft } from "./reports/assistantDraft";
import type { EntryInput } from "./api/schemas";
import { DRAFT_REPORT, obslogApi, obslogData, SIGNED_REPORT } from "./test/fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const WRITER = ["obslog.log.read", "obslog.reports.read", "obslog.log.write", "obslog.reports.write", "dataapi.segments.read"];
const POST_S = obslogData().posts.find((p) => p.display_name.includes(" S "))!.id;

const REPORT_FIELDS = { volcano: "volcano1", kind: "weekly", period_start: "2026-12-01", narrative: "Seismicity fell through the week.", recommendations: "Keep 3 km.", status: "signed" };
const ENTRY_FIELDS = {
  post_id: POST_S,
  observed_at: "2026-12-20T01:30:00Z",
  weather: "overcast",
  visibility: "fog",
  plume: { observed: true, height_m: 600, colour: "grey", drift: "SW", intensity: "thick" },
  sounds: ["rumble", "whistle"],
  activity: [{ kind: "rockfall", direction: "SE", count: 4, runout_m: 800, place: "Gamma" }, { kind: "lahar", direction: "S" }],
  notes: "Rockfalls heard at night.",
  frames: [{ sid: "x", sha256: "y", start: "z", station: "" }],
};

function stub(draft: unknown, draftStatus = 200) {
  const writes: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: WRITER.includes(permission) }))) });
      if (u.pathname === "/api/iam/v1/tokens:exchange") return json({ token: "assistant-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
      if (u.pathname === "/api/assistant/v1/drafts/d-1") return json(draft, draftStatus);
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        if (u.pathname === "/api/obslog/v1/reports") return json({ ...obslogData().reports.find((r) => r.id === DRAFT_REPORT), id: "rpt-new" }, 201);
        return json({ error: "not in this test" }, 409);
      }
      if (u.pathname.startsWith("/api/data/")) return json({ streams: [] });
      return obslogApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function mount(path: string, route: string, el: ReactNode) {
  const shell = { app: { id: "obslog", basePath: "/obslog" }, user: { subject: "a@x", principal: "user:a@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={el} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("assistant draft mapping", () => {
  it("takes a report's kind, date, slot and text of the right type", () => {
    expect(startFromDraft({ kind: "six_hourly", period_start: "2026-12-01", slot: 2 }, "Asia/Jakarta")).toEqual({ kind: "six_hourly", date: "2026-12-01", slot: 2 });
    expect(startFromDraft({ kind: "yearly", period_start: 3, slot: 7 }, "Asia/Jakarta")).toEqual({});
    expect(textFromDraft({ narrative: "N", recommendations: 4, status: "signed" })).toEqual({ narrative: "N" });
  });

  it("takes an observation's known fields, never frames or another post", () => {
    const base: EntryInput = { post_id: "p-1", observed_at: "2026-12-20T00:00:00.000Z", weather: "clear", visibility: "good", visibility_km: null, summit: "clear", plume: { observed: false, colour: "", intensity: "", height_m: null, drift: "" }, activity: [], incandescence: "none", sounds: [], notes: "", frames: [] };
    const out = entryFromDraft({ ...ENTRY_FIELDS, incandescence: "bright" }, base, [POST_S]);
    expect(out).toEqual({
      ...base,
      post_id: POST_S,
      observed_at: "2026-12-20T01:30:00.000Z",
      weather: "overcast",
      plume: { observed: true, height_m: 600, colour: "grey", drift: "SW", intensity: "thick" },
      sounds: ["rumble"],
      activity: [{ kind: "rockfall", direction: "SE", count: 4, runout_m: 800, place: "Gamma" }],
      notes: "Rockfalls heard at night.",
    });
    expect(entryFromDraft({ post_id: "elsewhere" }, base, [POST_S]).post_id).toBe("p-1");
  });
});

describe("obslog from an assistant draft", () => {
  it("opens the new report form preselected, creates only on the person's click, and hands the draft on", async () => {
    const { writes } = stub({ id: "d-1", kind: "obslog_report", title: "Week report", fields: REPORT_FIELDS });
    mount("/obslog/reports?assistantDraft=d-1", "/obslog/reports", <ReportsPage />);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 8000 });
    expect(screen.getByText("Filled in from the assistant's draft “Week report”")).toBeTruthy();
    expect((within(dialog).getByLabelText("Kind") as HTMLSelectElement).value).toBe("weekly");
    expect(within(dialog).getByDisplayValue("2026-12-01")).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Draft report" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/obslog/reports/rpt-new?assistantDraft=d-1"));
    expect(writes).toEqual([{ method: "POST", path: "/api/obslog/v1/reports", body: { volcano: "volcano1", kind: "weekly", period_start: "2026-12-01" } }]);
  });

  it("fills a draft report's unsaved text, saves only when the person saves, and leaves a signed one alone", async () => {
    const { writes } = stub({ id: "d-1", kind: "obslog_report", title: "", fields: REPORT_FIELDS });
    mount(`/obslog/reports/${DRAFT_REPORT}?assistantDraft=d-1`, "/obslog/reports/:id", <ReportPage />);
    expect(await screen.findByText("Filled in from the assistant's draft", {}, { timeout: 8000 })).toBeTruthy();
    expect(((await screen.findByLabelText("Narrative")) as HTMLTextAreaElement).value).toBe("Seismicity fell through the week.");
    expect((screen.getByLabelText("Recommendations") as HTMLTextAreaElement).value).toBe("Keep 3 km.");
    await new Promise((r) => setTimeout(r, 50));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save text" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toEqual({ method: "PUT", path: `/api/obslog/v1/reports/${DRAFT_REPORT}`, body: { narrative: "Seismicity fell through the week.", recommendations: "Keep 3 km." } });
    cleanup();
    stub({ id: "d-1", kind: "obslog_report", title: "", fields: REPORT_FIELDS });
    mount(`/obslog/reports/${SIGNED_REPORT}?assistantDraft=d-1`, "/obslog/reports/:id", <ReportPage />);
    expect(await screen.findByText(/Signed: it can no longer change/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText("Seismicity fell through the week.")).toBeNull();
    expect(screen.queryByText(/Filled in from the assistant/)).toBeNull();
  });

  it("fills the new observation and saves only when the person saves", async () => {
    const { writes } = stub({ id: "d-1", kind: "obslog_entry", title: "Night watch", fields: ENTRY_FIELDS });
    mount("/obslog/log/new?assistantDraft=d-1", "/obslog/log/new", <EntryPage />);
    expect(await screen.findByText("Filled in from the assistant's draft “Night watch”", {}, { timeout: 8000 })).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("Rockfalls heard at night."));
    expect((screen.getByRole("spinbutton", { name: "Height above the summit" }) as HTMLInputElement).value).toBe("600");
    await new Promise((r) => setTimeout(r, 50));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save observation" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]!.path).toBe("/api/obslog/v1/entries");
    expect(writes[0]!.body).toMatchObject({ post_id: POST_S, weather: "overcast", plume: { observed: true, colour: "grey", height_m: 600, drift: "SW" }, activity: [{ kind: "rockfall", direction: "SE", count: 4 }], frames: [] });
  });

  it("keeps the normal forms and warns when the draft is for another form or cannot be read", async () => {
    stub({ id: "d-1", kind: "obslog_report", title: "", fields: ENTRY_FIELDS });
    mount("/obslog/log/new?assistantDraft=d-1", "/obslog/log/new", <EntryPage />);
    expect(await screen.findByText("That assistant draft is not for this form", {}, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("");
    cleanup();
    stub({ error: "gone" }, 404);
    mount("/obslog/reports?assistantDraft=d-1", "/obslog/reports", <ReportsPage />);
    expect(await screen.findByText("The assistant's draft could not be loaded", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
