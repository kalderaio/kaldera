import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../../src/test/fixtures/demo.json";
import { gasApi } from "../test/fixtures";
import { TrendsPage } from "./TrendsPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const DAY = 86_400_000;
let trends: URLSearchParams[] = [];

function mount(path: string) {
  trends = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: permission === "gas.data.read" }))) });
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      if (u.pathname === "/api/gas/v1/trends") trends.push(u.searchParams);
      return gasApi(u.pathname + u.search) ?? json({ error: "not found" });
    }),
  );
  const shell = { app: { id: "gas", basePath: "/gas" }, user: { subject: "v@kaldera.local", principal: "user:v@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={<TrendsPage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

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

describe("gas trends deep links", () => {
  const first = (demo as { "/api/registry/v1/network": { volcanoes: { id: string }[] } })["/api/registry/v1/network"].volcanoes[0]!.id;

  it("shows the shortest span covering the linked window", async () => {
    const start = new Date(Date.now() - 20 * DAY).toISOString();
    const end = new Date(Date.now() - 19 * DAY).toISOString();
    mount(`/gas/trends?volcano=${first}&start=${start}&end=${end}`);
    expect(await screen.findByRole("group", { name: /the last 30 days/i }, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Time span") as HTMLSelectElement).value).toBe("30");
    await waitFor(() => expect(trends.at(-1)?.get("days")).toBe("30"));
    expect(trends.at(-1)?.get("volcano")).toBe(first);
  });

  it("says when the linked volcano has nothing here, instead of showing another", async () => {
    mount("/gas/trends?volcano=nowhere");
    expect(await screen.findByRole("heading", { name: /isn't set up for nowhere/ })).toBeTruthy();
    expect(screen.queryByRole("group", { name: /the last/i })).toBeNull();
  });

  it("keeps the default span for a reversed window", async () => {
    mount("/gas/trends?start=2026-06-02T00:00:00Z&end=2026-06-01T00:00:00Z");
    expect(await screen.findByRole("group", { name: /the last 90 days/i }, { timeout: 8000 })).toBeTruthy();
    expect(trends.at(-1)?.get("days")).toBe("90");
  });
});
