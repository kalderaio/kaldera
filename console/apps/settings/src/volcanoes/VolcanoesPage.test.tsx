import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { broken, changed, GROUPS, SECTIONS } from "./sections";
import { VolcanoesPage } from "./VolcanoesPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const DOC = { display_name: "Volcano One", timezone: "UTC", stations: ["XX.A"], location: { summit: { lat: 1, lon: 2, elevation_m: 3000 }, radius_km: 20 }, noise: { enabled: false } } as VolcanoDoc;
let puts: { doc: VolcanoDoc }[];

beforeEach(() => {
  setToken("test");
  setLocale("en");
  puts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (u.pathname === "/api/events/v1/settings") return json({ scopes: [{ scope: "v1", version: 1, updated_by: "r@x", updated_at: "2026-12-01T00:00:00Z", note: "", doc: DOC }] });
      if (u.pathname === "/api/events/v1/settings/v1" && init?.method === "PUT") {
        puts.push(JSON.parse(String(init.body)));
        return json({ scope: "v1", version: 2, updated_by: "r@x", updated_at: "2026-12-02T00:00:00Z", note: "", doc: puts[0]!.doc });
      }
      return json({ error: "not found" }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(path = "/settings/volcanoes") {
  const shell = { app: { id: "settings", basePath: "/settings" }, user: { subject: "r@x", principal: "user:r@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <VolcanoesPage />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return within(await screen.findByRole("navigation", { name: "Topics" }));
}

describe("volcano settings topics", () => {
  it("lists every topic once and gives each field one owner", () => {
    expect(GROUPS.flatMap((g) => g.items).sort()).toEqual(Object.keys(SECTIONS).sort());
    const owns = Object.values(SECTIONS).flatMap((s) => [...s.owns] as string[]);
    expect(new Set(owns).size).toBe(owns.length);
    expect(broken("velocity", ["location.vp_vs"])).toBe(true);
    expect(broken("place", ["location.vp_vs"])).toBe(false);
    expect(changed("picks", { location: { radius_km: 1 } } as VolcanoDoc, { location: { radius_km: 2 } } as VolcanoDoc)).toBe(false);
  });

  it("shows one topic at a time and saves edits from several together", async () => {
    const topics = await mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Volcano Two" } });
    expect(topics.getByRole("button", { name: /^Name and stations/ }).textContent).toContain("Changed");
    expect(topics.getByRole("button", { name: /^Velocity changes/ }).textContent).toContain("Off");
    fireEvent.click(topics.getByRole("button", { name: "Velocity model" }));
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    fireEvent.change(screen.getByDisplayValue("20"), { target: { value: "30" } });
    fireEvent.click(topics.getByRole("button", { name: /^Name and stations/ }));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Volcano Two");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.doc).toMatchObject({ display_name: "Volcano Two", location: { radius_km: 30 } });
  });

  it("opens the topic in the address, and the first one for an unknown topic", async () => {
    let topics = await mount("/settings/volcanoes?section=noise");
    expect(topics.getByRole("button", { current: true }).textContent).toContain("Velocity changes");
    cleanup();
    topics = await mount("/settings/volcanoes?section=toString");
    expect(topics.getByRole("button", { current: true }).textContent).toContain("Name and stations");
  });
});
