import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { GuidePage } from "./guides/GuidesPages";

function mount(path: string) {
  const shell = { app: { id: "developer", basePath: "/developer" }, notify: vi.fn(), navigate: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/developer/guides/:section/:id" element={<GuidePage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}
const language = () => screen.getByRole("article").getAttribute("lang");

afterEach(() => {
  cleanup();
  setLocale("en");
});

it("shows a guide in the reader's language, and in English when asked", async () => {
  setLocale("id");
  mount("/developer/guides/getting-started/running");
  await screen.findByRole("heading", { level: 1, name: "Menjalankan platform secara lokal" });
  expect(language()).toBe("id");
  expect(screen.getByRole("link", { name: "Baca dalam bahasa Inggris" }).getAttribute("href")).toBe("/developer/guides/getting-started/running?lang=en");
  cleanup();

  mount("/developer/guides/getting-started/running?lang=en");
  await screen.findByRole("heading", { level: 1, name: "Running the platform locally" });
  expect(language()).toBe("en");
  expect(screen.getByRole("link", { name: "Baca terjemahannya" })).toBeTruthy();
});
