import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import recorded from "../test/recorded.json";
import { alarmsApi } from "../test/fixtures";
import { AlarmPage } from "./AlarmPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const [path, alarm] = Object.entries(recorded as Record<string, unknown>).find(([k]) => /^\/alarms\/[^/?]+$/.test(k)) as [string, Record<string, unknown>];

function mount(sourceRef: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (u.pathname === `/api/alarms/v1${path}`) return json({ ...alarm, source_ref: sourceRef });
      return alarmsApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  const shell = { app: { id: "alarms", basePath: "/alarms" }, user: { subject: "a@x.test", principal: "user:a@x.test" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path.replace("/alarms", "/a")]}>
          <Routes>
            <Route path="/a/:id" element={<AlarmPage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setLocale("en");
  setToken("test");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an alarm's page", () => {
  it("links to the console page the alarm is about", async () => {
    mount("/settings/volcanoes?volcano=volcano1");
    const link = await screen.findByRole("link", { name: "Open the page this is about" });
    expect(link.getAttribute("href")).toBe("/settings/volcanoes?volcano=volcano1");
  });

  it.each(["//evil.example/x", "https://evil.example", "/\\evil.example", "station/XX.ST02", ""])("does not link to %s", async (ref) => {
    mount(ref);
    await screen.findByRole("region", { name: "About this alarm" });
    expect(screen.queryByRole("link", { name: "Open the page this is about" })).toBeNull();
  });
});
