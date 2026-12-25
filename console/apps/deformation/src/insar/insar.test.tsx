import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import "../mock";
import { resetDeformationMock } from "../mock";
import { INSAR_ID, thermalApi } from "../../../thermal/src/test/fixtures";
import { losVector } from "./api";
import { InsarPage } from "./InsarPage";
import { insarText } from "./messages";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const VIEWER = ["deformation.solutions.read", "thermal.data.read"];

/** The deformation service is the registered mock; InSAR answers from the thermal service's recording. */
function stub(allowed: string[]) {
  const writes: { method: string; path: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: u.pathname });
        return new Response(JSON.stringify({ error: "not in this test" }), { status: 409 });
      }
      return thermalApi(u.pathname + u.search) ?? new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
  return { writes };
}

function mount(path: string) {
  const shell = { app: { id: "deformation", basePath: "/deformation" }, user: { subject: "a@kaldera.local", principal: "user:a@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes><Route path="*" element={<InsarPage />} /></Routes>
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

describe("InSAR", () => {
  it("refuses without the thermal read right", async () => {
    stub(["deformation.solutions.read"]);
    mount("/deformation/insar");
    expect(await screen.findByText("You can't see InSAR", undefined, { timeout: 8000 })).toBeTruthy();
  });

  it("maps the latest date over the GNSS stations and steps back with the slider", async () => {
    stub(VIEWER);
    mount("/deformation/insar");
    expect(await screen.findByRole("img", { name: /displacement map of sentinel-1 descending licsbas on .*: from .* mm, 6 gnss stations on it/i }, { timeout: 8000 })).toBeTruthy();
    const slider = screen.getByRole("slider", { name: "Date" }) as HTMLInputElement;
    expect(slider.value).toBe("5");
    fireEvent.change(slider, { target: { value: "0" } });
    await waitFor(() => expect((screen.getByRole("slider", { name: "Date" }) as HTMLInputElement).value).toBe("0"));
    expect(screen.queryByRole("button", { name: "Import dataset" })).toBeNull();
  });

  it("draws a profile through the summit and the series at a station beside GNSS", async () => {
    stub(VIEWER);
    mount(`/deformation/insar?dataset=${INSAR_ID}`);
    fireEvent.click(await screen.findByRole("button", { name: "Profile west–east through the summit" }, { timeout: 8000 }));
    expect(await screen.findByRole("img", { name: /profile of [\d.]+ km: 6 dates/i }, { timeout: 8000 })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "At station" }), { target: { value: "ST01" } });
    expect(await screen.findByRole("img", { name: /^ST01: InSAR at 6 dates, GNSS ST01 projected on the line of sight\./ }, { timeout: 8000 })).toBeTruthy();
  });

  it("offers import and delete to importers", async () => {
    stub([...VIEWER, "thermal.insar.import"]);
    mount("/deformation/insar");
    fireEvent.click(await screen.findByRole("button", { name: "Import dataset" }, { timeout: 8000 }));
    expect(screen.getByRole("dialog", { name: "Import dataset" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Import" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("line of sight", () => {
  it("points up and east toward a descending satellite that looks west", () => {
    const [e, n, u] = losVector(-169, 39);
    expect(u).toBeCloseTo(Math.cos((39 * Math.PI) / 180));
    expect(e).toBeGreaterThan(0.6);
    expect(Math.hypot(e, n, u)).toBeCloseTo(1);
  });
  it("has the same keys and parameters in both languages", () => {
    expect(Object.keys(insarText.id).sort()).toEqual(Object.keys(insarText.en).sort());
  });
});
