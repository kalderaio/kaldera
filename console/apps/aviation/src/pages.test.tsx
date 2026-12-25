import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import { aviationApi } from "./test/fixtures";
import { ComposePage } from "./compose/ComposePage";
import { NoticePage } from "./notices/NoticePage";
import { NoticesPage } from "./notices/NoticesPage";
import { ObservationsPage } from "./observations/ObservationsPage";
import { OverviewPage } from "./overview/OverviewPage";
import { SettingsPage } from "./settings/SettingsPage";
import { Frame } from "./shared/Frame";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["aviation.notices.list", "aviation.observations.list", "registry.network.read"];
const ANALYST = [...VIEWER, "aviation.notices.create", "aviation.observations.update", "aviation.settings.read"];
const REVIEWER = [...ANALYST, "aviation.notices.approve", "aviation.notices.send"];
const OWNER = [...REVIEWER, "aviation.settings.update"];

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        return json({ error: "not in this test" }, 409);
      }
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      return aviationApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, el: ReactNode, route = "*", subject = "admin@kaldera.local") {
  const shell = { app: { id: "aviation", basePath: "/aviation" }, user: { subject, principal: `user:${subject}` }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={el} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("aviation pages", () => {
  it("draws each volcano with its colour code and when the next notice is due", async () => {
    stub(VIEWER);
    mount("/aviation", <OverviewPage />);
    const drawing = await screen.findByRole("img", { name: /Aviation colour code ORANGE/i }, { timeout: 8000 });
    expect(drawing.getAttribute("aria-label")).toMatch(/summit/i);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });

  it("keeps compose and settings from a viewer", async () => {
    stub(VIEWER);
    mount("/aviation/compose", <Frame need="aviation.notices.create"><ComposePage /></Frame>);
    expect(await screen.findByText("You cannot see this page")).toBeTruthy();
  });

  it("redraws the column to scale as the height is typed, beside the text", async () => {
    stub(ANALYST);
    mount("/aviation/compose/vona-tiwtiuy6bj", <ComposePage />, "/aviation/compose/:id");
    const input = await screen.findByLabelText("Height in metres", {}, { timeout: 8000 });
    const before = screen.getAllByRole("img").map((i) => i.getAttribute("aria-label")).join(" | ");
    expect(before).toMatch(/7[,.]600/);
    fireEvent.change(input, { target: { value: "12000" } });
    await waitFor(() => expect(screen.getAllByRole("img").map((i) => i.getAttribute("aria-label")).join(" | ")).toMatch(/12[,.]000/));
    expect(screen.getByText(/VA CLD HGT: ABV 39000FT AMSL|VA CLD HGT: 39000FT AMSL|VA CLD HGT: (ABV )?12000M AMSL/)).toBeTruthy();
  });

  it("does not let the submitter approve their own notice", async () => {
    stub(REVIEWER);
    mount("/aviation/notices/vona-pending", <NoticePage />, "/aviation/notices/:id", "analyst@kaldera.local");
    expect(await screen.findByText("Another reviewer must approve it.", {}, { timeout: 8000 })).toBeTruthy();
    const approve = await screen.findByRole("button", { name: /Approve and send/ });
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(approve);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers another reviewer approval, and shows a sent notice's exact text and deliveries", async () => {
    stub(REVIEWER);
    mount("/aviation/notices/vona-pending", <NoticePage />, "/aviation/notices/:id");
    expect(await screen.findByText(/Read the text, then approve/, {}, { timeout: 8000 })).toBeTruthy();
    cleanup();
    mount("/aviation/notices/vona-s16", <NoticePage />, "/aviation/notices/:id");
    expect(await screen.findByText(/NOTICE NR: 2026\/15/, {}, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByText("Delivery")).toBeTruthy();
  });

  it("lists notices, observations and settings", async () => {
    stub(OWNER);
    mount("/aviation/notices", <NoticesPage />);
    expect((await screen.findAllByText(/2026\/15/, {}, { timeout: 8000 })).length).toBeGreaterThan(0);
    cleanup();
    mount("/aviation/observations", <ObservationsPage />);
    expect(await screen.findByRole("group", { name: /observation/i }, { timeout: 8000 })).toBeTruthy();
    cleanup();
    mount("/aviation/settings", <SettingsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Recipients" }, { timeout: 8000 }));
    expect(await screen.findByRole("heading", { name: /^Recipients/ })).toBeTruthy();
  });
});
