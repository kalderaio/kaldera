import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setToken } from "@openkaldera/sdk";
import { resetBroadcastMock } from "../mock";
import { BroadcastsPage } from "../broadcasts/BroadcastsPage";
import { HomePage } from "../home/HomePage";
import { OrganisationsPage } from "../organisations/OrganisationsPage";
import { SettingsPage } from "../settings/SettingsPage";
import { TemplatesPage } from "../templates/TemplatesPage";

const Where = () => <output data-testid="where">{useLocation().search}</output>;

function mount(path: string, page: ReactNode) {
  const shell = { app: null, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, notify: () => {}, navigate: () => {} } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          {page}
          <Where />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}
const rows = (table: string) => within(screen.getByRole("table", { name: table })).getAllByRole("rowheader");

beforeAll(() => setToken("test"));
beforeEach(() => {
  resetBroadcastMock();
  vi.stubGlobal("fetch", async (input: string) => {
    const q = new URLSearchParams(String(input).split("?")[1] ?? "");
    const results = q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: true })));
    return new Response(JSON.stringify({ results }), { headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => (cleanup(), vi.unstubAllGlobals()));

describe("broadcast lists", () => {
  it("narrow broadcasts by stage, and give the whole list back", async () => {
    mount("/broadcast/broadcasts", <BroadcastsPage />);
    const stage = await screen.findByRole("button", { name: /^Drafts/ });
    const all = rows("Broadcasts").length;
    fireEvent.click(stage);
    expect(stage.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("where").textContent).toBe("?status=draft");
    expect(rows("Broadcasts").length).toBe(Number(stage.textContent!.match(/\d+/)![0]));
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(rows("Broadcasts").length).toBe(all);
  });

  it("search templates and choose organisations by type", async () => {
    mount("/broadcast/templates", <TemplatesPage />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search templates" }), { target: { value: "road" } });
    expect(rows("Templates").map((r) => r.textContent)).toEqual([expect.stringMatching(/^Road closure/)]);
    cleanup();
    mount("/broadcast/organisations?type=school", <OrganisationsPage />);
    expect((await screen.findByRole("table", { name: "Organisations" })) && rows("Organisations").length).toBe(2);
  });

  it("keep unsaved sending rules while the suppression list is open", async () => {
    mount("/broadcast/settings", <SettingsPage />);
    const words = await screen.findByLabelText("Opt-out words");
    fireEvent.change(words, { target: { value: "HALT" } });
    fireEvent.click(screen.getByRole("tab", { name: "Suppression list" }));
    expect(await screen.findByRole("table", { name: "Suppression list" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Sending rules" }));
    expect((screen.getByLabelText("Opt-out words") as HTMLInputElement).value).toBe("HALT");
  });

  it("name what waits on the operator and link to it", async () => {
    mount("/broadcast", <HomePage />);
    expect((await screen.findByRole("link", { name: "1 broadcast awaits approval" })).getAttribute("href")).toBe("/broadcast/broadcasts?status=pending_approval");
  });
});
