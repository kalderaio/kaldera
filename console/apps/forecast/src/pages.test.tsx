import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axe from "axe-core";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { contextApi, FIT_ID, forecastApi, VOLCANO } from "./test/fixtures";
import { OverviewPage } from "./overview/OverviewPage";
import { RulesPage } from "./rules/RulesPage";
import { FfmPage } from "./ffm/FfmPage";
import { DvvPage } from "./dvv/DvvPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["forecast.data.read", "alarms.alarms.read"];
const REVIEWER = [...VIEWER, "forecast.fits.update", "forecast.settings.update", "alarms.settings.update"];
const T = { timeout: 8000 };

function stub(allowed: string[], over: (path: string, method: string) => Response | null = () => null) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const method = init?.method ?? "GET";
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (method !== "GET") writes.push({ method, path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      return over(u.pathname, method) ?? forecastApi(u.pathname + u.search, method) ?? contextApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode) {
  const notify = vi.fn();
  const shell = { app: { id: "forecast", basePath: "/forecast" }, user: { subject: "r@kaldera.local", principal: "user:r@kaldera.local" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={el} />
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function violations() {
  const r = await axe.run(document.body, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] }, rules: { "color-contrast": { enabled: false }, region: { enabled: false }, "page-has-heading-one": { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
}

describe("forecast pages", () => {
  it("shows only the refusal without the read right", async () => {
    stub([]);
    mount("/forecast", <OverviewPage />);
    expect(await screen.findByText("You can't see forecasts", undefined, T)).toBeTruthy();
  });

  it("overview: each rule with its conditions against their thresholds, the latest forecast and dv/v", async () => {
    stub(VIEWER);
    mount("/forecast", <OverviewPage />);
    const list = await screen.findByRole("list", { name: "2 rules" }, T);
    const tiles = Array.from(list.children) as HTMLElement[];
    expect(tiles).toHaveLength(2);
    expect(within(tiles[0]!).getByText("VT swarm with rising RSAM")).toBeTruthy();
    expect(within(tiles[0]!).getByText("Firing")).toBeTruthy();
    expect(within(tiles[0]!).getByRole("img", { name: "Now 41 against ≥ 30" })).toBeTruthy();
    expect(within(tiles[1]!).getByText("Off")).toBeTruthy();
    expect(within(tiles[1]!).getByText("no data")).toBeTruthy();
    expect(screen.getByText("1 of 2 firing", { exact: false })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "VT swarm acceleration" })).toBeTruthy();
    expect(screen.getAllByRole("img", { name: /forecast window from/ })).toHaveLength(2);
    expect(await screen.findByRole("img", { name: /^dv\/v over 60 days/ })).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("Decision support.");
  });

  it("overview points to Settings → Volcanoes when noise is off", async () => {
    stub(VIEWER);
    mount(`/forecast?volcano=othervolcano`, <OverviewPage />);
    expect(await screen.findByText("Ambient-noise monitoring is off for this volcano.", undefined, T)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Settings → Volcanoes" }).getAttribute("href")).toBe("/settings/volcanoes?section=noise");
    expect(await screen.findByText("No criteria yet")).toBeTruthy();
  });

  it("rules: draws the rule, back-tests the draft and lets a viewer not save", async () => {
    const { writes } = stub(VIEWER);
    mount(`/forecast/rules?volcano=${VOLCANO}`, <RulesPage />);
    expect(await screen.findByRole("textbox", { name: "Name" }, T)).toHaveProperty("value", "VT swarm with rising RSAM");
    expect(screen.getByText(/VT swarm with rising RSAM raises a high alarm when/)).toBeTruthy();
    expect(await screen.findByRole("list", { name: "3 versions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save rules" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(screen.getAllByRole("spinbutton", { name: "Events" })[0]!, { target: { value: "25" } });
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run back-test" }));
    expect(await screen.findByRole("img", { name: /would have fired in 1 episode/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Condition 1, Events \(VTA, VTB\) in 24 h ≥ 25: held at/ })).toBeTruthy();
    expect(screen.getByRole("table", { name: "1 episode" })).toBeTruthy();
    const bt = writes.find((w) => w.path === "/api/alarms/v1/criteria-backtest");
    expect(bt?.body).toMatchObject({ volcano: VOLCANO, step_s: 3600, rule: { id: "vt-rsam-unrest", match: "all", conditions: [{ input: { kind: "event_rate", types: ["VTA", "VTB"] }, measure: "count", window_h: 24, op: ">=", value: 25 }, { measure: "ratio", baseline_h: 72 }] } });
    expect(writes.some((w) => w.method === "PUT")).toBe(false);
  });

  it("rules: a reviewer adds a condition and saves the whole document with a note", async () => {
    const { writes } = stub(REVIEWER, (path, method) => (method === "PUT" && path === `/api/alarms/v1/criteria/${VOLCANO}` ? json({ scope: VOLCANO, version: 4, doc: { rules: [] }, updated_by: "r", updated_at: new Date().toISOString(), note: "" }) : null));
    const { notify } = mount(`/forecast/rules?volcano=${VOLCANO}`, <RulesPage />);
    await screen.findByRole("textbox", { name: "Name" }, T);
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(screen.getByRole("group", { name: "Condition 3" })).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save rules" });
    await waitFor(() => expect(save.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(save);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Why" }), { target: { value: "Add a third condition" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(writes.find((w) => w.method === "PUT")).toBeTruthy());
    const put = writes.find((w) => w.method === "PUT")!;
    expect(put.body).toMatchObject({ version: 3, note: "Add a third condition" });
    const doc = (put.body as { doc: { rules: { id: string; conditions: unknown[]; at_least?: number }[] } }).doc;
    expect(doc.rules.map((r) => r.id)).toEqual(["vt-rsam-unrest", "deep-pressurisation"]);
    expect(doc.rules[0]!.conditions).toHaveLength(3);
    expect(doc.rules[1]!.at_least).toBe(2);
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success", header: "Rules saved as version 4" })));
  });

  it("rules: open with the alarm right alone, from the events catalogue's volcanoes; last firing and DR waves", async () => {
    const { writes } = stub(["alarms.alarms.read"]);
    const seen: string[] = [];
    const f = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (seen.push(new URL(input, "http://x").pathname), f(input, init)));
    mount(`/forecast/rules?volcano=${VOLCANO}`, <RulesPage />);
    await screen.findByRole("textbox", { name: "Name" }, T);
    expect(seen).toContain("/api/events/v1/volcanoes");
    expect(seen).not.toContain("/api/forecast/v1/volcanoes");
    expect(await screen.findByText(/last fired .* UTC/)).toBeTruthy();
    expect(screen.getByText(/never fired/)).toBeTruthy();
    expect(screen.getAllByText(/Counted in 1 h bins: .* events\/h\./).length).toBeGreaterThan(0);
    fireEvent.change(screen.getAllByRole("combobox", { name: "Input" })[0]!, { target: { value: "dr" } });
    const wave = screen.getByRole("combobox", { name: "Waves" });
    expect(wave).toHaveProperty("value", "surface");
    fireEvent.change(wave, { target: { value: "body" } });
    fireEvent.change(screen.getAllByRole("combobox", { name: "Station" })[0]!, { target: { value: "XX.ST03" } });
    fireEvent.click(screen.getByRole("button", { name: "Run back-test" }));
    await waitFor(() => expect((writes.find((w) => w.path === "/api/alarms/v1/criteria-backtest")?.body as { rule: { conditions: { input: unknown }[] } } | undefined)?.rule.conditions[0]?.input).toEqual({ kind: "dr", station: "XX.ST03", wave: "body" }));
  });

  it("rules: a new rule needs a station before it can be back-tested", async () => {
    stub(REVIEWER);
    mount(`/forecast/rules?volcano=${VOLCANO}`, <RulesPage />);
    await screen.findByRole("textbox", { name: "Name" }, T);
    fireEvent.click(screen.getAllByRole("button", { name: "New rule" })[0]!);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "New rule 3");
    expect(screen.getByRole("textbox", { name: "Id" })).toHaveProperty("value", "new-rule-3");
    fireEvent.change(screen.getByRole("combobox", { name: "Input" }), { target: { value: "rsam" } });
    expect(screen.getByRole("button", { name: "Run back-test" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/New rule 3: condition 1: pick a station/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Station" }), { target: { value: "XX.ST03" } });
    expect(screen.getByRole("button", { name: "Run back-test" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("failure forecast: computes a preview and plots the inverse rate, fits, windows and hindcasts", async () => {
    const { writes } = stub(VIEWER);
    mount(`/forecast/ffm?volcano=${VOLCANO}`, <FfmPage />);
    expect(await screen.findByRole("table", { name: "1 stored forecast" }, T)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save forecast" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compute" }));
    expect(await screen.findByRole("img", { name: /^Inverse rate in 48 bins; Linear \(inverse rate\): failure .+; Maximum likelihood: failure .+ to open-ended$/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: "16 hindcast forecasts, each from its cut time to its window" })).toBeTruthy();
    expect(screen.getAllByText(/Decision support: a forecast from one precursor's trend/).length).toBeGreaterThan(0);
    expect(screen.getByText("fewer than 30 events in the fit window")).toBeTruthy();
    expect(screen.getByText("75 %")).toBeTruthy();
    const body = writes.find((w) => w.path === "/api/forecast/v1/ffm/preview")!.body as Record<string, unknown>;
    expect(body).toMatchObject({ volcano: VOLCANO, input: { kind: "event_rate" }, bin_h: 6, methods: ["linear", "mle"], p: null, fit_start: null, observed_tf: null });
  });

  it("failure forecast: opens a stored fit and lets a reviewer delete it after confirming", async () => {
    const { writes } = stub(REVIEWER);
    mount(`/forecast/ffm?volcano=${VOLCANO}&fit=${FIT_ID}`, <FfmPage />);
    expect(await screen.findByRole("heading", { name: "VT swarm acceleration" }, T)).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^Inverse rate in 48 bins/ })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Delete VT swarm acceleration" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes).toContainEqual({ method: "DELETE", path: `/api/forecast/v1/ffm/fits/${FIT_ID}`, body: null }));
  });

  it("dv/v: stacked panels beside seismicity and tilt, pair coverage and the correlations", async () => {
    stub(VIEWER);
    mount(`/forecast/dvv?volcano=${VOLCANO}`, <DvvPage />);
    expect(await screen.findByRole("img", { name: /^dv\/v over 60 days .* with 2 pairs drawn$/ }, T)).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Coherence from/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /events over 91 days/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: "Radial tilt at ST02, trend 0.42 µrad per day" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Pairs drawn/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "XX.ST01" }));
    expect(screen.getByRole("img", { name: /with 1 pair drawn$/ })).toBeTruthy();
    expect(screen.getByRole("list", { name: "2 pairs" })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^Correlations of XX\.ST01-XX\.ST03 over 30 days .* 1 empty, lags up to 30 s$/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recompute" })).toBeNull();
  });

  it("dv/v: a reviewer requests a recompute from a day", async () => {
    const { writes } = stub(REVIEWER);
    const { notify } = mount(`/forecast/dvv?volcano=${VOLCANO}`, <DvvPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Recompute" }, T));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByLabelText("From day"), { target: { value: "2026-11-01" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recompute" }));
    await waitFor(() => expect(writes).toContainEqual({ method: "POST", path: "/api/forecast/v1/dvv/recompute", body: { volcano: VOLCANO, from: "2026-11-01" } }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
  });

  it("dv/v: says where to turn noise on when it is off", async () => {
    stub(VIEWER);
    mount("/forecast/dvv?volcano=othervolcano", <DvvPage />);
    expect(await screen.findByText("Noise monitoring is not enabled", undefined, T)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Settings → Volcanoes" })).toBeTruthy();
  });

  it("has no axe violations with a back-test and a forecast drawn", async () => {
    stub(REVIEWER);
    mount(`/forecast/rules?volcano=${VOLCANO}`, <RulesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Run back-test" }, T));
    await screen.findByRole("table", { name: "1 episode" });
    expect(await violations()).toEqual([]);
    cleanup();
    stub(REVIEWER);
    mount(`/forecast/ffm?volcano=${VOLCANO}`, <FfmPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Compute" }, T));
    await screen.findByRole("img", { name: /^Inverse rate in 48 bins/ });
    expect(await violations()).toEqual([]);
  }, 30_000);
});
