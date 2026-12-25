import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { EditorPage } from "../editor/EditorPage";
import { NewPage } from "../new/NewPage";
import { assessmentFixture, assessmentJson, levelsJson } from "../test/fixtures";
import { startFromDraft, textFromDraft } from "./assistantDraft";
import { textOf } from "../api/schemas";
import { addDays, zonedDate } from "./period";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const TZ = "Asia/Jakarta";
const START = addDays(zonedDate(Date.now(), TZ), -8);
const ID = "11111111-1111-4111-8111-111111111111";
const FIELDS = { volcano: "volcano1", kind: "weekly", period_start: START, summary_id: "Kegempaan menurun.", summary_en: "Seismicity decreased.", level: "waspada", status: "published" };

function stub(draft: unknown, opts: { draftStatus?: number; create?: "created" | "exists" } = {}) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const p = u.pathname;
      if (p === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (p === "/api/iam/v1/tokens:exchange") return json({ token: "assistant-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
      if (p === "/api/assistant/v1/drafts/d-1") return json(draft, opts.draftStatus ?? 200);
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: p, body: init.body ? JSON.parse(String(init.body)) : null });
        if (p === "/api/events/v1/assessments") return opts.create === "exists" ? json({ existing_id: "exists-1" }, 409) : json(assessmentJson({ id: "new-1" }), 201);
        return json(assessmentJson(JSON.parse(String(init.body))), 200);
      }
      if (p === "/api/events/v1/volcanoes")
        return json({ volcanoes: [{ id: "othervolcano", display_name: "Other Volcano", timezone: TZ }, { id: "volcano1", display_name: "Volcano 1", timezone: TZ }] });
      if (p === `/api/events/v1/assessments/${ID}`) return json(assessmentJson());
      if (p === "/api/events/v1/activity-levels") return json(levelsJson());
      if (p === "/api/events/v1/event-types") return json({ types: [] });
      return json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function mount(path: string, route: string, el: ReactNode) {
  const shell = { app: { id: "assessment", basePath: "/assessment" }, user: { subject: "ana@obs", principal: "user:ana@obs" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("assistant draft mapping", () => {
  it("takes the kind and period, and the text and level of the right type", () => {
    expect(startFromDraft({ kind: "weekly", period_start: "2026-12-01" }, TZ)).toEqual({ kind: "weekly", period: { from: "2026-12-01", to: "2026-12-07" } });
    expect(startFromDraft({ kind: "special", period_start: "2026-12-01", period_end: "2026-12-03" }, TZ)).toEqual({ kind: "special", period: { from: "2026-12-01", to: "2026-12-03" } });
    expect(startFromDraft({ kind: "monthly", period_start: "2026-12-01" }, TZ)).toBeNull();
    expect(startFromDraft({ kind: "daily", period_start: 5 }, TZ)).toBeNull();
    const base = textOf(assessmentFixture());
    const out = textFromDraft({ ...FIELDS, interpretation_en: 3, level: "red", author: "x" }, base);
    expect(out).toEqual({ ...base, summary_id: "Kegempaan menurun.", summary_en: "Seismicity decreased." });
    expect(textFromDraft({ level: "siaga" }, base).level).toBe("siaga");
  });
});

describe("a report from an assistant draft", () => {
  it("preselects the volcano, kind and period, creates only on the person's click, and hands the draft on", async () => {
    const { writes } = stub({ id: "d-1", kind: "assessment", title: "Weekly Volcano 1", fields: FIELDS });
    mount("/assessment/new?volcano=othervolcano&assistantDraft=d-1", "/assessment/new", <NewPage />);
    expect(await screen.findByText("Filled in from the assistant's draft “Weekly Volcano 1”", {}, { timeout: 8000 })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("radio", { name: /Weekly/ }).getAttribute("aria-checked")).toBe("true"));
    expect((screen.getByLabelText("Week ending") as HTMLInputElement).value).toBe(addDays(START, 6));
    expect(screen.getByTestId("where").textContent).toContain("volcano=volcano1");
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Create and fill the evidence" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/assessment/reports/new-1?assistantDraft=d-1"));
    expect(writes).toEqual([{ method: "POST", path: "/api/events/v1/assessments", body: { volcano: "volcano1", kind: "weekly", period_start: START } }]);
  });

  it("hands the draft on to a report that already exists", async () => {
    stub({ id: "d-1", kind: "assessment", title: "", fields: FIELDS }, { create: "exists" });
    mount("/assessment/new?assistantDraft=d-1", "/assessment/new", <NewPage />);
    await waitFor(() => expect(screen.getByRole("radio", { name: /Weekly/ }).getAttribute("aria-checked")).toBe("true"), { timeout: 8000 });
    fireEvent.click(screen.getByRole("button", { name: "Create and fill the evidence" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/assessment/reports/exists-1?assistantDraft=d-1"));
  });

  it("fills the editor's unsaved text and saves only when the person saves", async () => {
    const { writes } = stub({ id: "d-1", kind: "assessment", title: "Weekly Volcano 1", fields: FIELDS });
    mount(`/assessment/reports/${ID}?assistantDraft=d-1`, "/assessment/reports/:id", <EditorPage />);
    expect(await screen.findByText("Filled in from the assistant's draft “Weekly Volcano 1”", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByDisplayValue("Kegempaan menurun.")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toMatchObject({ method: "PUT", path: `/api/events/v1/assessments/${ID}`, body: { summary_id: "Kegempaan menurun.", summary_en: "Seismicity decreased.", level: "waspada" } });
    expect(writes[0]!.body).not.toHaveProperty("status");
  });

  it("keeps the normal form and warns when the draft is for another form or cannot be read", async () => {
    stub({ id: "d-1", kind: "vona", title: "", fields: FIELDS });
    mount("/assessment/new?assistantDraft=d-1", "/assessment/new", <NewPage />);
    expect(await screen.findByText("That assistant draft is not for this form", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Daily/ }).getAttribute("aria-checked")).toBe("true");
    cleanup();
    stub({ error: "gone" }, { draftStatus: 404 });
    mount(`/assessment/reports/${ID}?assistantDraft=d-1`, "/assessment/reports/:id", <EditorPage />);
    expect(await screen.findByText("The assistant's draft could not be loaded", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByDisplayValue("Kegempaan menurun.")).toBeNull();
  });
});
