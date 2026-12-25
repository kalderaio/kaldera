/** The relocation panel against a stubbed catalogue and IAM: selecting, starting, following and deciding a run. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setToken } from "@openkaldera/sdk";
import { volcanoSchema } from "../../api";
import { RelocatePanel, type SelectMode } from "./RelocatePanel";
import type { Pt } from "./selection";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const summit = { latitude: -7.54, longitude: 100.44 };
const volcano = volcanoSchema.parse({ id: "volcano1", display_name: "Volcano 1", timezone: "UTC", location: { model: { name: "generic", layers: [{ top_km: -3, vp_km_s: 2.5 }] }, models: [{ name: "faster", layers: [{ top_km: -3, vp_km_s: 3 }] }] } });
const marks = [{ id: "a", x: 0.2, y: 0.2 }, { id: "b", x: 0.5, y: 0.4 }, { id: "c", x: 4, y: 4 }];
const at = (dKm: number, depth: number) => ({ time: iso(T0), latitude: summit.latitude + dKm / 111.19, longitude: summit.longitude, depth_km: depth, method: "nonlinloc-generic-v1" });

const run = (status: string, extra: Record<string, unknown> = {}) => ({
  name: "//events.openkaldera.org/catalogues/main/relocations/r1", id: "r1", catalogue: "main", volcano: "volcano1", status,
  options: { cc: true, max_pair_km: 5, model: "faster" }, selection: { kind: "lasso", label: "Lasso", polygon: [[0, 0], [1, 0], [1, 1]] },
  event_count: 2, stage: "", progress_done: 0, progress_total: 0, created_by: "sei", created_at: iso(T0), updated_at: iso(T0), ...extra,
});
const done = run("done", {
  summary: { events: 2, pairs: 1, catalogue_dt: 6, cc_dt: 4, clusters: 1, relocated: 1, method: "growclust-faster-v1" },
  results: [
    { event_id: "a", based_on_version: 1, before: at(0, 2), origin: { ...at(0.3, 2.2), method: "growclust-faster-v1" }, cluster: 1, diff_times: 10, rms_p_s: 0.01, rms_s_s: 0.02 },
    { event_id: "b", based_on_version: 1, skipped: "not_clustered" },
  ],
});

let allowed: boolean;
let current: Record<string, unknown>;
let calls: { method: string; path: string; body: unknown }[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  setToken("test-token");
  allowed = true;
  current = run("running", { stage: "correlating", progress_done: 25, progress_total: 100 });
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const method = init?.method ?? "GET";
      calls.push({ method, path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed }))) });
      if (u.pathname === "/api/events/v1/relocations" && method === "GET") return json({ runs: [current] });
      if (u.pathname === "/api/events/v1/relocations" && method === "POST") return json(run("queued"), 201);
      if (u.pathname === "/api/events/v1/relocations/r1") return json(current);
      if (u.pathname === "/api/events/v1/relocations/r1/accept") {
        current = { ...done, status: "accepted", accepted: { written: 1, skipped: [] } };
        return json(current);
      }
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({ polygon: initial = [] as Pt[], run: initialRun = null as string | null }) {
  const [mode, setMode] = useState<SelectMode>("lasso");
  const [polygon, setPolygon] = useState<Pt[]>(initial);
  const [runId, setRunId] = useState<string | null>(initialRun);
  return <RelocatePanel volcano={volcano} catalogue="main" marks={marks} start={T0} end={T0 + 7 * 86400_000} tz="UTC" summit={summit} mode={mode} setMode={setMode} polygon={polygon} setPolygon={setPolygon} runId={runId} setRunId={setRunId} />;
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("relocation panel", () => {
  it("selects by lasso or range and starts a run with its options", async () => {
    wrap(<Harness polygon={[[0, 0], [1, 0], [1, 1], [0, 1]]} />);
    expect(screen.getByText("2 events selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Time range" }));
    expect(screen.getByText("3 events selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Lasso" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "faster" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Cross-correlation" }));
    const start = screen.getByRole("button", { name: "Start relocation" });
    await waitFor(() => expect(start.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(start);
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const body = calls.find((c) => c.method === "POST")!.body as { events: string[]; options: Record<string, unknown>; selection: { kind: string; polygon: Pt[] } };
    expect(body.events).toEqual(["a", "b"]);
    expect(body.options).toEqual({ cc: false, max_pair_km: 5, model: "faster" });
    expect(body.selection.kind).toBe("lasso");
    expect(body.selection.polygon.length).toBe(4);
  });

  it("keeps the start for reviewers and lists the runs with progress", async () => {
    allowed = false;
    wrap(<Harness polygon={[[0, 0], [1, 0], [1, 1], [0, 1]]} />);
    expect(await screen.findByText(/Correlating pairs/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    const start = screen.getByRole("button", { name: "Start relocation" });
    expect(start.getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => expect(start.getAttribute("title")).toMatch(/reviewer/));
  });

  it("shows a done run's moves and accepts it after confirming", async () => {
    current = done;
    wrap(<Harness run="r1" />);
    expect((await screen.findAllByText(/1 of 2 relocated/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("img", { name: /before \(hollow\) and after/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Shift of each relocated event" })).toBeTruthy();
    expect(screen.getByText(/1 event skipped: not clustered 1/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText(/1 origin written/)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith("/accept") && c.method === "POST")).toBe(true);
  });
});
