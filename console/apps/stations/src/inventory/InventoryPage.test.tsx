import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import fixture from "./inventory.fixture.json";
import { InventoryPage } from "./InventoryPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const diff = {
  applied: false,
  format: "seiscomp",
  warnings: [],
  networks: [
    {
      code: "XX",
      status: "changed",
      version: 3,
      stations: [],
      epochs: [
        { sid: "FDSN:XX_ST01_00_H_H_Z", station: "ST01", start: "2020-01-01T00:00:00Z", status: "changed", fields: ["sample_rate"], old: { sid: "FDSN:XX_ST01_00_H_H_Z", kind: "waveform", location: "00", channel: "HHZ", sample_rate: 100, start: "2020-01-01T00:00:00Z" }, new: { sid: "FDSN:XX_ST01_00_H_H_Z", kind: "waveform", location: "00", channel: "HHZ", sample_rate: 200, start: "2020-01-01T00:00:00Z" } },
        { sid: "FDSN:XX_ST09_00_H_H_Z", station: "ST09", start: "2026-12-01T00:00:00Z", status: "added", fields: [], new: { sid: "FDSN:XX_ST09_00_H_H_Z", kind: "waveform", location: "00", channel: "HHZ", sample_rate: 100, start: "2026-12-01T00:00:00Z" } },
      ],
    },
  ],
};

function stub(allowed: string[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (u.pathname === "/api/registry/v1/inventory") return json(fixture);
      if (u.pathname === "/api/registry/v1/inventory/import") {
        calls.push(`${init?.method} ${u.search}`);
        return json(u.searchParams.get("dry_run") === "true" ? diff : { ...diff, applied: true });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return calls;
}

function mount() {
  const shell = { app: { id: "stations", basePath: "/stations" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>
          <InventoryPage />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("stream inventory", () => {
  it("draws every network's epochs and names the version", async () => {
    stub(["registry.inventory.read"]);
    mount();
    expect(await screen.findByRole("img", { name: "Stream epochs of XX ST01 · Dev station 1 over time" })).toBeTruthy();
    expect(screen.getByText(/Version 3 · admin@kaldera.local/)).toBeTruthy();
    const imp = screen.getByRole("button", { name: /Import/ }) as HTMLButtonElement;
    await waitFor(() => expect(imp.disabled || imp.getAttribute("aria-disabled") === "true").toBe(true));
  });

  it("folds a station's derived bands into one lane until opened", async () => {
    stub(["registry.inventory.read"]);
    mount();
    const open = await screen.findAllByRole("button", { name: "Show SS.UX0–UXF · 16 bands" });
    expect(open[0]!.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(open[0]!);
    expect(screen.getAllByRole("button", { name: "Fold SS.UX0–UXF · 16 bands" })[0]!.getAttribute("aria-expanded")).toBe("true");
  });

  it("checks an import, shows the changed epochs, then applies it", async () => {
    const calls = stub(["registry.inventory.read", "registry.inventory.update"]);
    mount();
    await screen.findByRole("img", { name: /XX ST01/ });
    fireEvent.click(screen.getByRole("button", { name: /Import/ }));
    const dialog = await screen.findByRole("dialog");
    const file = new File(["<seiscomp/>"], "volcano1.xml", { type: "application/xml" });
    fireEvent.change(within(dialog).getByLabelText("File"), { target: { files: [file] } });
    const check = within(dialog).getByRole("button", { name: "Check changes" });
    await waitFor(() => expect((check as HTMLButtonElement).disabled || check.getAttribute("aria-disabled") === "true").toBe(false));
    fireEvent.click(check);
    expect(await within(dialog).findByRole("img", { name: "Stream epochs the import changes in network XX" })).toBeTruthy();
    expect(within(dialog).getByText("1 added · 0 removed · 1 changed")).toBeTruthy();
    expect(calls).toEqual(["POST ?format=seiscomp&name=volcano1.xml&dry_run=true"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(calls[1]).toBe("POST ?format=seiscomp&name=volcano1.xml"));
  });
});
