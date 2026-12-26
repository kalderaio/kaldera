/** Importing into an external catalogue: upload or fetch, preview the plan (counts, map, time axis, table), then apply. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setToken } from "@openkaldera/sdk";
import { ImportPage } from "./ImportPage";

const catalogue = (id: string, over: Record<string, unknown> = {}) => ({
  name: `//events.openkaldera.org/catalogues/${id}`, id, display_name: id, kind: "research", volcanoes: ["volcano1"], description: "", visibility: "members", settings: { automatic: [] },
  archived_at: null, created_at: "2026-11-01T00:00:00Z", created_by: "a", members: [], ...over,
});
const EXTERNAL = catalogue("regional", {
  display_name: "REGIONAL", kind: "external",
  settings: { automatic: [], source: { agency: "REGIONAL", fdsnws: "https://fdsn.example.org" }, match: { time_s: 8, distance_km: 25, magnitude: 0.8 } },
});
const pt = (id: string, time: string, lat: number | null, lon: number | null) => ({ id, time, type: "VTA", latitude: lat, longitude: lon, depth_km: 4, magnitude: 2.1, magnitude_type: "ML" });

function planFor(applied: boolean) {
  return {
    catalogue: "regional", compare_with: "main", volcano: "volcano1", type: "VTA", uri: "events.xml", match: { time_s: 8, distance_km: 25, magnitude: 0.8 },
    start: "2026-11-01T00:00:00Z", end: "2026-11-01T01:00:00Z",
    counts: { incoming: 3, new: 1, updated: 1, unchanged: 0, skipped: 1, matched: 1, local_only: 1 },
    events: [
      { ...pt(applied ? "n1" : "", "2026-11-01T00:00:00Z", -7.55, 100.44), public_id: "smi:regional/1", agency: "REGIONAL", action: "new", match: { left: "", right: "l1", dt_s: 1.5, distance_km: 2.2, dmag: 0.3 } },
      { ...pt("e2", "2026-11-01T01:00:00Z", -7.6, 100.5), public_id: "smi:regional/2", agency: "REGIONAL", action: "update", existing: "e2", match: null },
      { ...pt("", "0001-01-01T00:00:00Z", null, null), public_id: "", agency: "", action: "skip", reason: "event smi:regional/3 has no origin", match: null },
    ],
    local: [pt("l1", "2026-11-01T00:00:01Z", -7.54, 100.45), pt("l2", "2026-11-01T00:30:00Z", -7.53, 100.46)],
    applied,
  };
}

let allowed: boolean;
let posts: Record<string, unknown>[];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  setToken("test-token");
  allowed = true;
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const p = u.pathname;
      if (p === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed || permission === "events.catalogues.get" }))) });
      if (p === "/api/events/v1/catalogues") return json({ catalogues: [catalogue("main", { display_name: "main", kind: "official", volcanoes: [] }), EXTERNAL, catalogue("lab", { display_name: "Lab" })] });
      if (p === "/api/events/v1/catalogues/regional") return json(EXTERNAL);
      if (p === "/api/events/v1/catalogues/lab") return json(catalogue("lab", { display_name: "Lab" }));
      if (p === "/api/events/v1/volcanoes") return json({ volcanoes: [{ id: "volcano1", display_name: "Volcano 1", timezone: "UTC", location: { summit: { lat: -7.5407, lon: 100.4457, elevation_m: 2930 } } }] });
      if (p === "/api/events/v1/event-types")
        return json({ types: [{ code: "VTA", name_en: "VT A", color: "#d6336c", sort: 1, active: true }, { code: "VTB", name_en: "VT B", color: "#f76707", sort: 2, active: true }] });
      if (p === "/api/events/v1/catalogues/regional/import" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        return json(planFor(!body.dry_run));
      }
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(id = "regional") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/picker/catalogues/${id}/import`]}>
        <Routes>
          <Route path="/picker/catalogues/:id/import" element={<ImportPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function ready() {
  await screen.findByRole("heading", { level: 1, name: "Import into REGIONAL" });
  await screen.findByRole("option", { name: "VTA" });
  await screen.findByRole("option", { name: "Volcano 1" });
}

describe("the import page", () => {
  it("previews an uploaded file against main, draws the plan, and applies it after confirming", async () => {
    setup();
    await ready();
    expect(screen.getByText(/never merged into the observatory's own/)).toBeTruthy();
    const preview = screen.getByRole("button", { name: "Preview" });
    expect(preview.hasAttribute("disabled") || preview.getAttribute("aria-disabled") === "true").toBe(true);

    const file = new File(['<?xml version="1.0"?><q:quakeml xmlns:q="http://quakeml.org/xmlns/quakeml/1.2"/>'], "events.xml", { type: "text/xml" });
    fireEvent.change(screen.getByLabelText("QuakeML file"), { target: { files: [file] } });
    await screen.findByText(/^events\.xml, 1 KiB$/);
    fireEvent.change(screen.getByRole("combobox", { name: "Event type" }), { target: { value: "VTA" } });
    expect((screen.getByRole("spinbutton", { name: "Time (s)" }) as HTMLInputElement).value).toBe("8");

    await waitFor(() => expect(screen.getByRole("button", { name: "Preview" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByRole("list", { name: "Plan for 3 incoming events" });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ file_name: "events.xml", volcano: "volcano1", type: "VTA", compare_with: "main", match: { time_s: 8, distance_km: 25, magnitude: 0.8 }, dry_run: true });
    expect(String(posts[0]!.quakeml)).toContain("quakeml");

    const tiles = screen.getByRole("list", { name: "Plan for 3 incoming events" });
    expect(within(tiles).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["New1", "Update1", "Unchanged0", "Skipped1", "Matched1", "Only in Main (official)1"]);
    expect(screen.getByRole("img", { name: /^Map of epicentres around the summit: REGIONAL as circles, Main \(official\) as squares, 1 matched pair joined/ })).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Time axis: REGIONAL above, Main \(official\) below, 1 matched pair joined/ })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Incoming events" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("New");
    expect(rows[0]!.textContent).toContain("2.1 ML");
    expect(rows[0]!.textContent).toContain("1.5");
    expect(rows[2]!.textContent).toContain("has no origin");

    fireEvent.click(screen.getByRole("button", { name: "Apply import" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("1 new event and 1 update are stored; 1 event is skipped");
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply import" }));
    await screen.findByText("Import applied");
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ file_name: "events.xml", dry_run: false });
  });

  it("asks to preview again when the form changes after a preview", async () => {
    setup();
    await ready();
    fireEvent.change(screen.getByLabelText("QuakeML file"), { target: { files: [new File(["<q/>"], "a.xml")] } });
    await screen.findByText(/^a\.xml/);
    fireEvent.change(screen.getByRole("combobox", { name: "Event type" }), { target: { value: "VTA" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByRole("table", { name: "Incoming events" });
    fireEvent.change(screen.getByRole("combobox", { name: "Event type" }), { target: { value: "VTB" } });
    expect(screen.getByText(/The form changed since this preview/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply import" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("fetches from the agency's FDSN service over a period and circle", async () => {
    setup();
    await ready();
    fireEvent.click(screen.getByRole("radio", { name: "Fetch from REGIONAL's FDSN service" }));
    fireEvent.change(screen.getByLabelText("From (UTC)"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("To (UTC)"), { target: { value: "2026-11-30" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Radius (km)" }), { target: { value: "80" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Min. magnitude" }), { target: { value: "2.5" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Event type" }), { target: { value: "VTB" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Compare with" }), { target: { value: "lab" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByRole("table", { name: "Incoming events" });
    expect(posts[0]).toEqual({
      fetch: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z", max_radius_km: 80, min_magnitude: 2.5 },
      volcano: "volcano1", type: "VTB", compare_with: "lab", match: { time_s: 8, distance_km: 25, magnitude: 0.8 }, dry_run: true,
    });
  });

  it("needs the reviewer role to preview or apply", async () => {
    allowed = false;
    setup();
    await ready();
    fireEvent.change(screen.getByLabelText("QuakeML file"), { target: { files: [new File(["<q/>"], "a.xml")] } });
    await screen.findByText(/^a\.xml/);
    fireEvent.change(screen.getByRole("combobox", { name: "Event type" }), { target: { value: "VTA" } });
    const preview = screen.getByRole("button", { name: "Preview" });
    expect(preview.getAttribute("aria-disabled")).toBe("true");
    expect(preview.getAttribute("title")).toBe("Needs the reviewer role in this catalogue");
    fireEvent.click(preview);
    expect(posts).toHaveLength(0);
  });

  it("is only for external catalogues", async () => {
    setup("lab");
    await screen.findByRole("heading", { level: 1, name: "Only external catalogues import" });
  });
});
