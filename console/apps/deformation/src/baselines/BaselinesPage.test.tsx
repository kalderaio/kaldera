import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";

const codes = Array.from({ length: 100 }, (_, i) => `ST${String(i + 1).padStart(3, "0")}`);
const list = codes.flatMap((a, i) => codes.slice(i + 1).map((b, j) => ({ id: `${a}-${b}`, a, b, length_m: 4000, rate: (i * 7 + j) % 40, rate_sigma: 1, change_mm: 1, n_epochs: 90 })));

vi.mock("../shared/useNetwork", () => ({ useDfmNetwork: () => ({ isPending: false, data: { stations: codes.map((code) => ({ code })) } }) }));
vi.mock("../api/client", async (original) => ({
  ...(await original<object>()),
  useBaselines: () => ({ data: { from: "", to: "", baselines: list }, isPending: false, isError: false }),
  useBaselineSeries: () => ({ isPending: true }),
  useEvents: () => ({ data: [] }),
}));

const { BaselinesPage } = await import("./BaselinesPage");
afterEach(cleanup);

it("stays bounded with the 4,950 pairs of 100 stations", () => {
  setLocale("en");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  const shell = { app: { id: "deformation", basePath: "/deformation" }, user: { subject: "a" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>
          <BaselinesPage />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  const [matrix, table] = screen.getAllByRole("table") as [HTMLElement, HTMLElement];
  expect(within(matrix).getAllByRole("button").length).toBeLessThanOrEqual(28);
  expect(within(table).getAllByRole("row")).toHaveLength(26);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ST007 ST099" } });
  expect(within(table).getAllByRole("row")).toHaveLength(2);
});
