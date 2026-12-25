/** The Hypocentres page's 3D view, with the drawing itself replaced: jsdom has no WebGL. */
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { setToken } from "@openkaldera/sdk";
import { HypocentresPage } from "../HypocentresPage";

type Events = { hover: (key: string | null, x: number, y: number) => void; select: (key: string | null) => void; lost: () => void };
const drawing = vi.hoisted(() => ({ webgl: true, stages: [] as { events: unknown; calls: Record<string, unknown[][]>; disposed: boolean }[] }));

vi.mock("./Stage", () => ({
  gridStep: () => 1,
  Stage: class {
    constructor(_canvas: unknown, _theme: unknown, _text: unknown, events: unknown) {
      if (!drawing.webgl) throw new Error("no WebGL");
      const record = { events, calls: {} as Record<string, unknown[][]>, disposed: false };
      drawing.stages.push(record);
      return new Proxy(this, {
        get: (_target, name) => (...args: unknown[]) => {
          if (name === "dispose") record.disposed = true;
          (record.calls[String(name)] ??= []).push(args);
        },
      });
    }
  },
}));

const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const rows = [1, 2, 3].map((i) => ({
  id: `e${i}`, time: ago(i * 100), type: "VTA", latitude: -7.54 + i / 500, longitude: 100.44, depth_km: i, magnitude: 1.5, rms_s: 0.05,
  semi_major_km: 0.4, depth_uncertainty_km: 0.6, method: "nonlinloc-generic-v1", preferred: true,
}));
let terrain: unknown;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  setToken("test-token");
  drawing.webgl = true;
  drawing.stages = [];
  terrain = { e0_m: -4000, n0_m: -4000, step_m: 4000, cols: 3, rows: 3, elevation_m: [1000, 1100, 1000, 1200, 2900, 1200, 1000, 1100, null] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const p = new URL(input, "http://x").pathname;
      if (p === "/api/events/v1/volcanoes") return json({ volcanoes: [{ id: "volcano1", display_name: "Volcano 1", timezone: "UTC", location: { summit: { lat: -7.54, lon: 100.44, elevation_m: 2900 } } }] });
      if (p === "/api/events/v1/event-types") return json({ types: [{ code: "VTA", name_en: "Deep", name_id: "Dalam", color: "#d6336c", observation: "", sort: 1, active: true }] });
      if (p === "/api/events/v1/catalogues") return json({ catalogues: [] });
      if (p === "/api/events/v1/alerts") return json({ alerts: [] });
      if (p === "/api/events/v1/hypocenters") return json({ rows });
      if (p === "/api/fdsnws/v1/inventory") return json({ networks: [{ code: "XX", stations: [{ code: "ST01", latitude: -7.53, longitude: 100.45, elevation_m: 2100 }] }] });
      if (p === "/api/twin/v1/volcanoes/volcano1/terrain") return json({ origin: { lat: -7.54, lon: 100.44, elevation_m: 2900 }, terrain });
      return json({ error: "not found" }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let search = "";
function Where() {
  search = useLocation().search;
  return null;
}
function open(path = "/picker/hypocentres") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <HypocentresPage />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const last = (name: string) => drawing.stages.at(-1)?.calls[name]?.at(-1);
const slow = { timeout: 15_000 };

describe("3D view of the hypocentres", () => {
  it("opens from the page's switch, kept in the URL, and frees the drawing when left", async () => {
    open();
    fireEvent.click(await screen.findByRole("radio", { name: "3D" }, slow));
    expect(search).toContain("show=3d");
    await screen.findByRole("slider", { name: "Events until" }, slow);
    await waitFor(() => expect((last("setMarks")?.[0] as unknown[])?.length).toBe(3));
    await waitFor(() => expect(last("setGround")?.[0]).toMatchObject({ cols: 3, step: 4 }));
    expect(last("setStations")?.[0]).toMatchObject([{ code: "ST01", up: 2.1 }]);
    fireEvent.click(screen.getByRole("radio", { name: "Map and sections" }));
    expect(search).not.toContain("show=3d");
    await waitFor(() => expect(drawing.stages.every((s) => s.disposed)).toBe(true));
  }, 40_000);

  it("draws once, not again at every render, while events are pointed at and chosen", async () => {
    const r = open("/picker/hypocentres?show=3d");
    await waitFor(() => expect((last("setMarks")?.[0] as unknown[])?.length).toBe(3), slow);
    const stage = drawing.stages.at(-1)!;
    const [stages, marks] = [drawing.stages.length, stage.calls.setMarks!.length];
    const events = stage.events as Events;
    const key = (stage.calls.setMarks!.at(-1)![0] as { key: string; id: string }[]).find((m) => m.id === "e2")!.key;
    await waitFor(() => {
      events.hover(key, 10, 10);
      expect(last("setFocus")).toEqual([key, null]);
    });
    events.select(key);
    await waitFor(() => expect(search).toContain("event=e2"));
    await screen.findByRole("link", { name: "Open the event" });
    expect(last("setFocus")?.[1]).toBe(key);
    expect(drawing.stages.length).toBe(stages);
    expect(stage.calls.setMarks!.length).toBe(marks);
    const found = await axe.run(r.container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false }, "page-has-heading-one": { enabled: false } } });
    expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
  }, 40_000);

  it("says so when there is no elevation model, and draws no ground", async () => {
    terrain = null;
    open("/picker/hypocentres?show=3d");
    await screen.findByText(/^No elevation model for this area/, {}, slow);
    expect(last("setGround")).toEqual([null, 2.9]);
    expect(screen.queryByText("Contour lines")).toBeNull();
  }, 40_000);

  it("points to the map when the browser has no WebGL or loses it", async () => {
    drawing.webgl = false;
    open("/picker/hypocentres?show=3d");
    const alert = await screen.findByText("This browser cannot draw the 3D view", {}, slow);
    drawing.webgl = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(drawing.stages.length).toBeGreaterThan(0));
    expect(alert.isConnected).toBe(false);
    (drawing.stages.at(-1)!.events as Events).lost();
    fireEvent.click(await screen.findByRole("button", { name: "Map and sections" }));
    expect(search).not.toContain("show=3d");
  }, 40_000);
});
