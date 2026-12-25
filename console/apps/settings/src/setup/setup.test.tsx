import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { SetupInvite } from "./SetupInvite";
import { SetupPage } from "./SetupPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-12-01T00:00:00Z";

/** An installation as the services keep it, empty at first. */
function installation(allowed = true) {
  const s = {
    settings: { observatory: { name: "", short_name: "" }, defaults: { language: "", time_zone: "Etc/UTC", theme: "" } } as Record<string, unknown>,
    volcanoes: [] as Record<string, unknown>[],
    networks: [] as Record<string, unknown>[],
    sites: [] as Record<string, unknown>[],
    gateways: [] as { id: string; sources: Record<string, unknown>[] }[],
    inventory: {} as Record<string, { version: number; doc: Record<string, unknown> }>,
    docs: {} as Record<string, { version: number; doc: Record<string, unknown> }>,
    bindings: [] as unknown[],
    reports: [] as unknown[],
    watermarks: [] as unknown[],
    failInventory: false,
    calls: [] as string[],
  };
  const geo = (b: Record<string, unknown>) => ({ kind: "geo", lon: b.lon, lat: b.lat, elevation_m: b.elevation_m });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const method = init?.method ?? "GET";
      const b = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (method !== "GET") s.calls.push(`${method} ${u.pathname}`);
      switch (`${method} ${u.pathname}`) {
        case "GET /api/iam/v1/me/permissions":
          return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed }))) });
        case "GET /api/iam/v1/settings":
          return json({ settings: s.settings, version: 1 });
        case "PUT /api/iam/v1/settings":
          s.settings = b.settings as never;
          return json({ settings: s.settings, version: 2 });
        case "PUT /api/iam/v1/bindings":
          s.bindings.push(...(b.bindings as unknown[]));
          return json({});
        case "POST /api/iam/v1/service-tokens":
          return json({ token: "secret-token", subject: b.subject, kind: b.kind, expires_at: AT, id: "t1" });
        case "GET /api/registry/v1/network":
          return json({ organization: { id: "org", display_name: "O" }, units: [{ id: "unit", display_name: "O", kind: "observatory", organization_id: "org", volcano_ids: [] }], volcanoes: s.volcanoes, networks: s.networks, sites: s.sites, gateways: s.gateways });
        case "POST /api/registry/v1/volcanoes": {
          const v = { id: "north-peak", display_name: b.display_name, gvp_number: "", country: "", type: "", placement: geo(b), classification: "public" };
          s.volcanoes.push(v);
          return json(v, 201);
        }
        case "POST /api/registry/v1/networks":
          s.networks.push({ id: "net-xx", organization_id: "org", classification: "internal", ...b });
          return json({}, 201);
        case "POST /api/registry/v1/sites":
          s.sites.push({ id: "site-st01", classification: "restricted", planned_only: false, ...b, placement: geo(b) });
          return json({}, 201);
        case "GET /api/registry/v1/inventory":
          return json({ networks: Object.values(s.inventory).map((n) => n.doc), versions: Object.entries(s.inventory).map(([code, n]) => ({ code, version: n.version })) });
        case "PUT /api/registry/v1/inventory/networks/XX":
          if (s.failInventory) return json({ error: "the store is away" }, 503);
          s.inventory.XX = { version: (b.version as number) + 1, doc: b.doc as never };
          return json({});
        case "POST /api/registry/v1/gateways":
          s.gateways.push({ ...(b as { id: string }), sources: [] });
          return json({}, 201);
        case "PUT /api/registry/v1/gateways/gateway-1/sources/seedlink":
          s.gateways[0]!.sources = [{ id: "seedlink", ...b }];
          return json({});
        case "GET /api/events/v1/settings":
          return json({ scopes: Object.entries(s.docs).map(([scope, d]) => ({ scope, version: d.version, doc: d.doc, updated_by: "a", updated_at: AT, note: "" })) });
        case "PUT /api/events/v1/settings/north-peak":
          s.docs["north-peak"] = { version: (b.version as number) + 1, doc: b.doc as never };
          return json({ scope: "north-peak", ...s.docs["north-peak"], updated_by: "a", updated_at: AT, note: "" });
        case "GET /api/device/v1/gateways":
          return json({ gateways: s.reports });
        case "GET /api/ingest/v1/waveforms/watermarks":
          return json({ hop: "ingest", streams: s.watermarks });
        case "GET /api/fdsnws/v1/series":
          return new Response(null, { status: 204 });
      }
      return json({ error: `not stubbed: ${method} ${u.pathname}` }, 404);
    }),
  );
  return s;
}

function mount(ui = <SetupPage />) {
  const shell = { app: { id: "settings", basePath: "/settings" }, user: { subject: "admin@x", principal: "user:admin@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={["/settings/setup"]}>{ui}</MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));

/** WCAG A and AA, on the step that is open. */
async function accessible() {
  const r = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"], rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`)).toEqual([]);
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("first installation", () => {
  it("goes from an empty installation to a watched volcano", async () => {
    const s = installation();
    mount();

    await screen.findByLabelText("Name");
    await accessible();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "North Observatory" } });
    press("Save and continue");

    await screen.findByLabelText("Volcano's name");
    await accessible();
    fireEvent.change(screen.getByLabelText("Volcano's name"), { target: { value: "North Peak" } });
    type("Latitude", "-7.54");
    type("Longitude", "100.44");
    type("Elevation (m)", "2900");
    press("Save and continue");

    await screen.findByLabelText("Station code");
    await accessible();
    expect(s.docs["north-peak"]!.doc).toMatchObject({ display_name: "North Peak", timezone: "Etc/UTC", location: { summit: { lat: -7.54, lon: 100.44, elevation_m: 2900 } } });
    type("Network code", "xx");
    type("Station code", "st01");
    type("Station's name", "North flank");
    type("Latitude", "-7.55");
    type("Longitude", "100.45");
    type("Elevation (m)", "2400");
    press("Save and continue");

    await screen.findByLabelText("Server's address");
    await accessible();
    expect(s.networks[0]).toMatchObject({ code: "XX", volcano_ids: ["north-peak"] });
    expect(s.sites[0]).toMatchObject({ code: "ST01", network_code: "XX", monitors: ["north-peak"], owner_unit_id: "unit" });
    expect((s.inventory.XX!.doc.stations as { streams: unknown[] }[])[0]!.streams).toHaveLength(4);
    type("Server's address", "192.0.2.10");
    press("Save and show how to connect");

    expect(await screen.findByText(/gateway-1 has not reported yet/)).toBeTruthy();
    expect(s.gateways[0]!.sources[0]).toMatchObject({ kind: "seedlink", seedlink: { stations: ["XX_ST01"] } });
    expect(s.bindings).toEqual([{ resource: "//registry.openkaldera.org/volcanoes/north-peak/stations/ST01", role: "writer", principal: "device:gateway-1" }]);
    expect(screen.getByLabelText("/etc/kaldera/gateway-1.json").textContent).toContain('"addr": "192.0.2.10:18000"');
    press("Make a token");
    expect(await screen.findByText("secret-token")).toBeTruthy();
    await accessible();

    cleanup();
    s.watermarks.push({ sid: "FDSN:XX_ST01_00_H_H_Z", records: 1, samples: 100, last_end: AT, last_arrival: AT, latency_seconds: 1 });
    mount();
    const detector = await screen.findByRole("switch", { name: "Detect earthquakes" });
    await accessible();
    expect(detector.getAttribute("aria-checked")).toBe("false");
    press("Start monitoring");
    expect(await screen.findByText(/This volcano is being monitored/)).toBeTruthy();
    expect(s.docs["north-peak"]!.doc).toMatchObject({ stations: ["XX.ST01"], rsam: { enabled: true, input_channel: "HHZ" }, location: { summit: { lat: -7.54 } } });
    expect(screen.getByText("5 of 5 steps done")).toBeTruthy();
  });

  it("repairs a station that was half made, without making it twice", async () => {
    const s = installation();
    s.volcanoes.push({ id: "north-peak", display_name: "North Peak", gvp_number: "", country: "", type: "", placement: { kind: "geo", lat: -7.54, lon: 100.44, elevation_m: 2900 }, classification: "public" });
    s.docs["north-peak"] = { version: 1, doc: { display_name: "North Peak" } };
    s.settings = { observatory: { name: "N", short_name: "" } };
    s.failInventory = true;
    mount();
    fireEvent.change(await screen.findByLabelText("Network code"), { target: { value: "XX" } });
    type("Station code", "ST01");
    type("Station's name", "North flank");
    type("Latitude", "-7.55");
    type("Longitude", "100.45");
    type("Elevation (m)", "2400");
    press("Save and continue");
    expect(await screen.findByText(/the store is away/)).toBeTruthy();
    s.failInventory = false;
    await waitFor(() => expect(screen.getByRole("button", { name: "Save and continue" })).toHaveProperty("disabled", false));
    press("Save and continue");
    await screen.findByLabelText("Server's address");
    expect(s.calls.filter((c) => c === "POST /api/registry/v1/sites")).toHaveLength(1);
    expect(s.calls.filter((c) => c === "POST /api/registry/v1/networks")).toHaveLength(1);
  });

  it("is for platform owners", async () => {
    installation(false);
    mount();
    expect(await screen.findByText("Only a platform owner can do this")).toBeTruthy();
  });
});

describe("invitation on the home page", () => {
  it("shows while there is no volcano, to whoever may add one", async () => {
    installation();
    mount(<SetupInvite />);
    expect((await screen.findByRole("link", { name: "Start setup" })).getAttribute("href")).toBe("/settings/setup");
  });

  it("stays away otherwise", async () => {
    const s = installation();
    s.volcanoes.push({ id: "v", display_name: "V", gvp_number: "", country: "", type: "", placement: { kind: "redacted" }, classification: "public" });
    mount(<SetupInvite />);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("link", { name: "Start setup" })).toBeNull();
  });
});
