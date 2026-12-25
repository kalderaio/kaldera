import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { HasNetwork } from "./shared/HasNetwork";
import { useWorkspace } from "./shared/useWorkspace";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const station = (code: string, role: string) => ({ name: `//deformation.openkaldera.org/stations/${code}`, code, role, lon: 100, lat: -7, height_m: 1000, receiver: "", antenna: "", first_epoch: "2026-01-01T00:00:00Z", last_epoch: null, state: "reporting" });

function stub(volcanoes: string[]) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/deformation/v1/stations") {
        asked.push(u.searchParams.get("volcano") ?? "");
        const id = u.searchParams.get("volcano") || volcanoes[0]!;
        if (!volcanoes.includes(id)) return json({ error: `no network for volcano ${id}` }, 404);
        return json({ volcano: { id, lon: 100, lat: -7, elevation_m: 2900 }, volcanoes, stations: [station(`${id}-ref`, "reference"), station(`${id}-1`, "monitoring")] });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return asked;
}

function Where() {
  useWorkspace();
  const l = useLocation();
  return <output data-testid="where">{l.search}</output>;
}

function mount(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<><HasNetwork><h1>page</h1></HasNetwork><Where /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the chosen volcano", () => {
  it("asks for the volcano in the address, and says when it has no network", async () => {
    const asked = stub(["v1", "v2"]);
    mount("/deformation/gnss?volcano=v3");
    expect(await screen.findByRole("heading", { level: 1, name: "Deformation isn't set up for v3" })).toBeTruthy();
    expect(new Set(asked)).toEqual(new Set(["v3"]));
    expect(screen.queryByText("page")).toBeNull();
  });

  it("restores the window on every volcano, and the reference station on its own only", async () => {
    stub(["v1", "v2"]);
    sessionStorage.setItem("kal.deformation.view", JSON.stringify({ volcano: "v2", range: "90d", ref: "v2-1" }));
    mount("/deformation/tilt?volcano=v2");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("?volcano=v2&range=90d&ref=v2-1"));
    cleanup();
    sessionStorage.setItem("kal.deformation.view", JSON.stringify({ volcano: "v2", range: "90d", ref: "v2-1" }));
    mount("/deformation/tilt?volcano=v1");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("?volcano=v1&range=90d"));
  });
});
