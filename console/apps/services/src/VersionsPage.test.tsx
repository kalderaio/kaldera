import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { VersionsPage } from "./VersionsPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } });
const sv = (service: string, state: string, release = "1.4.0", commit = "9f1c2e7a4b3d5c6e7f80") => ({ service, layer: "applications", release, commit, inputs: "", read_at: "2026-12-06T00:00:00Z", answered: state !== "unreachable", state });

beforeEach(() => {
  setToken("test");
  setLocale("en");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (u.pathname === "/api/health/v1/health/versions")
        return json({ at: "2026-12-06T00:00:00Z", release: "1.4.0", services: [sv("ingest", "current"), sv("qc", "carried", "1.4.0", "1a2b"), sv("asl", "skewed", "1.3.2"), sv("thermal", "unreachable", "1.3.2"), { ...sv("mlpicker", "unknown", "", ""), read_at: undefined, answered: false }] });
      return new Response("{}", { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("versions page", () => {
  it("shows the platform release, the differing services first, and filters to them", async () => {
    const shell = { app: { id: "services", basePath: "/services" }, user: { subject: "a", principal: "user:a" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ShellContext.Provider value={shell}>
          <MemoryRouter>
            <VersionsPage />
          </MemoryRouter>
        </ShellContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("2 of 5 services on release 1.4.0")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Service versions" });
    const rows = within(table).getAllByRole("row").slice(1) as HTMLTableRowElement[];
    expect(rows.map((r) => r.cells[0]!.textContent)).toEqual(["asl", "thermal", "mlpicker", "Quality control", "Ingest"]);
    expect(within(rows[2]!).getByText("Unknown")).toBeTruthy();
    expect(rows[2]!.cells[5]!.textContent).toBe("Never answered");
    expect(within(rows[4]!).getByTitle("9f1c2e7a4b3d5c6e7f80").textContent).toBe("9f1c2e7a4b3d");
    fireEvent.click(screen.getByRole("radio", { name: /Only differing/ }));
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it("shows a service's mode from its details, and links the assistant's usage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const u = new URL(input, "http://x");
        if (u.pathname === "/api/iam/v1/me/permissions")
          return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
        if (u.pathname === "/api/health/v1/health/versions")
          return json({ at: "2026-12-06T00:00:00Z", release: "1.4.0", services: [{ ...sv("assistant", "current"), details: { mode: "claude", "model.chat": "chat-model", "model.deep": "deep-model" } }, sv("ingest", "current")] });
        return new Response("{}", { status: 404 });
      }),
    );
    const shell = { app: { id: "services", basePath: "/services" }, user: { subject: "a", principal: "user:a" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ShellContext.Provider value={shell}>
          <MemoryRouter>
            <VersionsPage />
          </MemoryRouter>
        </ShellContext.Provider>
      </QueryClientProvider>,
    );
    const mode = await screen.findByText(/Mode: claude/);
    expect(mode.getAttribute("title")).toBe("chat chat-model, deep deep-model");
    expect(screen.getByRole("link", { name: "Usage" }).getAttribute("href")).toBe("/assistant/usage");
  });
});
