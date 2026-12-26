import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import "../mock";
import { resetDeformationMock } from "../mock";
import { TiltPage } from "./TiltPage";

let search = "";
function Where() {
  search = useLocation().search;
  return null;
}

function mount(path: string) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 })));
  const shell = { app: { id: "deformation", basePath: "/deformation" }, user: { subject: "a@kaldera.local", principal: "user:a@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={<><TiltPage /><Where /></>} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  resetDeformationMock();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("tilt deep links", () => {
  it("opens on the linked tiltmeter and window, kept as the workspace's own days", async () => {
    mount("/deformation/tilt?station=ST03&start=2026-06-01T03:00:00Z&end=2026-06-30T12:00:00Z");
    expect(((await screen.findByLabelText("Tiltmeter", {}, { timeout: 5000 })) as HTMLSelectElement).value).toBe("ST03");
    expect((screen.getByLabelText("From (UTC)") as HTMLInputElement).value).toBe("2026-06-01");
    expect((screen.getByLabelText("To (UTC)") as HTMLInputElement).value).toBe("2026-06-30");
    await waitFor(() => expect(search).toBe("?station=ST03&from=2026-06-01&to=2026-06-30"));
  });

  it("falls back to the first tiltmeter and the default window", async () => {
    mount("/deformation/tilt?station=NOPE&start=2026-06-30T00:00:00Z&end=2026-06-01T00:00:00Z");
    expect(((await screen.findByLabelText("Tiltmeter", {}, { timeout: 5000 })) as HTMLSelectElement).value).toBe("ST01");
    expect(screen.queryByLabelText("From (UTC)")).toBeNull();
    await waitFor(() => expect(search).toBe("?station=NOPE"));
  });
});
