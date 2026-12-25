import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@kalderaio/i18n";
import { setToken } from "@kalderaio/sdk";
import { VolcanoPicker } from "./shared/frame";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const station = (code: string, role: string) => ({ name: `//deformation.kaldera.io/stations/${code}`, code, role, lon: 100, lat: -7, height_m: 1000, receiver: "", antenna: "", first_epoch: "2026-01-01T00:00:00Z", last_epoch: null, state: "reporting" });

function stub(volcanoes: string[]) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/deformation/v1/stations") {
        asked.push(u.searchParams.get("volcano") ?? "");
        const id = u.searchParams.get("volcano") || volcanoes[0]!;
        return json({ volcano: { id, lon: 100, lat: -7, elevation_m: 2900 }, volcanoes, stations: [station(`${id}-ref`, "reference"), station(`${id}-1`, "monitoring")] });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return asked;
}

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.search}</output>;
}

function mount(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<><VolcanoPicker /><Where /></>} />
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

describe("volcano picker", () => {
  it("is hidden when the service has one network", async () => {
    const asked = stub(["v1"]);
    mount("/deformation");
    await waitFor(() => expect(asked).toEqual([""]));
    expect(screen.queryByRole("combobox", { name: "Volcano" })).toBeNull();
  });

  it("switches the volcano in the address, keeping the window and dropping the last volcano's choices", async () => {
    const asked = stub(["v1", "v2"]);
    mount("/deformation/gnss?volcano=v1&range=1y&ref=v1-1&stations=v1-1");
    const select = await screen.findByRole("combobox", { name: "Volcano" });
    expect((select as HTMLSelectElement).value).toBe("v1");
    fireEvent.change(select, { target: { value: "v2" } });
    expect(screen.getByTestId("where").textContent).toBe("?range=1y&volcano=v2");
    await waitFor(() => expect(asked).toContain("v2"));
  });

  it("remembers the volcano for the tab", async () => {
    stub(["v1", "v2"]);
    sessionStorage.setItem("kal.deformation.view", JSON.stringify({ volcano: "v2", range: "90d" }));
    mount("/deformation/tilt");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("?volcano=v2&range=90d"));
  });
});
