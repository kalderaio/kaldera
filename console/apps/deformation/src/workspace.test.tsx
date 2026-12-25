import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { app } from "./index";
import { ViewSwitcher } from "./shared/frame";

const SOURCES = import.meta.glob<string>(["./**/*.{ts,tsx}", "!./mock/**", "!./**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("deformation app wiring", () => {
  it("never imports the preview mock at runtime", () => {
    expect(Object.keys(SOURCES)).toContain("./index.tsx");
    const offenders = Object.entries(SOURCES).filter(([, text]) => /(from|import)\s+["'](\.\.?\/)+mock(\/[^"']*)?["']/.test(text)).map(([p]) => p);
    expect(offenders).toEqual([]);
  });

  it("opens the analysis views edge to edge", () => {
    const layout = Object.fromEntries(app.routes.map((r) => [r.path, r.layout]));
    expect(layout).toMatchObject({ gnss: "workspace", baselines: "workspace", model: "workspace" });
    expect(layout[""]).toBeUndefined();
  });

  it("moves between views in one click and keeps the window and reference", () => {
    const shell = { app: { id: "deformation", basePath: "/deformation" }, user: { subject: "a", principal: "user:a" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ShellContext.Provider value={shell}>
          <MemoryRouter initialEntries={["/deformation/gnss?range=1y&ref=IGS20&stations=ST01"]}>
            <Routes>
              <Route path="*" element={<><ViewSwitcher /><Where /></>} />
            </Routes>
          </MemoryRouter>
        </ShellContext.Provider>
      </QueryClientProvider>,
    );
    const nav = screen.getByRole("navigation", { name: "Deformation views" });
    expect(nav.querySelector("[aria-current=page]")?.textContent).toBe("GNSS");
    fireEvent.click(screen.getByRole("link", { name: "Baselines" }));
    expect(screen.getByTestId("where").textContent).toBe("/deformation/baselines?range=1y&ref=IGS20");
    expect(nav.querySelector("[aria-current=page]")?.textContent).toBe("Baselines");
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    expect(screen.getByTestId("where").textContent).toBe("/deformation?range=1y&ref=IGS20");
  });
});
