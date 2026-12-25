import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineApp, defineMessages } from "@openkaldera/app-sdk";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { MemoryAppStore } from "./store";

const app = (id: string, name: string) =>
  defineApp({
    id,
    messages: defineMessages(`test.access.${id}.${Math.random()}`, { en: { appName: name, appDescription: name }, id: { appName: name, appDescription: name } }),
    category: "applications",
    layer: "applications",
    version: "1.0.0",
    routes: [{ path: "", element: <h1>{name} home</h1> }],
  });

const config: ConsoleConfig = {
  region: { id: "id-obs1", name: "Main City" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  apps: [app("picker", "Picker"), app("network", "Network"), app("help", "Help")],
};

let me: Record<string, unknown> = {};
function respond(url: string): Response {
  const path = url.split("?")[0];
  if (path === "/api/iam/v1/me") return Response.json(me);
  if (path === "/api/iam/v1/settings") return Response.json({ version: 1, settings: { observatory: { name: "Obs" }, defaults: {}, support: { name: "Platform desk", email: "desk@example.org" }, notice: {} } });
  return new Response("unavailable", { status: 503 });
}

function mount(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionProvider>
        <MemoryRouter initialEntries={[path]}>
          <ConsoleApp config={config} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

describe("app access", () => {
  beforeEach(() => {
    setToken("test-token");
    me = { subject: "intern@obs", principal: "user:intern@obs", kind: "user", apps: ["picker"] };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => respond(typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url)));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the no-access page, with whom to ask, for an app not granted", async () => {
    mount("/network");
    expect(await screen.findByRole("heading", { level: 1, name: "You don't have access to this app" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Network home" })).toBeNull();
    expect(await screen.findByRole("link", { name: "desk@example.org" })).toBeTruthy();
  });

  it("opens granted apps and the apps always allowed", async () => {
    mount("/picker");
    expect(await screen.findByRole("heading", { name: "Picker home" })).toBeTruthy();
    cleanup();
    mount("/help");
    expect(await screen.findByRole("heading", { name: "Help home" })).toBeTruthy();
  });

  it("lists only granted apps in the Services menu and on the home page", async () => {
    mount("/");
    const all = await screen.findByRole("heading", { name: "All services" });
    const home = all.closest("section")!;
    expect(await within(home).findByRole("link", { name: "Picker" })).toBeTruthy();
    expect(within(home).queryByRole("link", { name: "Network" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Services" })[0]!);
    const menu = await screen.findByRole("dialog", { name: /Services/ });
    expect(within(menu).queryByRole("link", { name: /Network/ })).toBeNull();
    expect(within(menu).getAllByRole("link", { name: /Picker/ }).length).toBeGreaterThan(0);
  });

  it("opens every app for ['*'] and only the ones always allowed for an empty or absent list", async () => {
    me = { subject: "admin@obs", principal: "user:admin@obs", kind: "user", apps: ["*"] };
    mount("/network");
    expect(await screen.findByRole("heading", { name: "Network home" })).toBeTruthy();
    cleanup();
    me = { subject: "new@obs", principal: "user:new@obs", kind: "user", apps: [] };
    mount("/network");
    expect(await screen.findByRole("heading", { level: 1, name: "You don't have access to this app" })).toBeTruthy();
    cleanup();
    me = { subject: "old@obs", principal: "user:old@obs", kind: "user" };
    mount("/picker");
    expect(await screen.findByRole("heading", { level: 1, name: "You don't have access to this app" })).toBeTruthy();
    cleanup();
    mount("/help");
    expect(await screen.findByRole("heading", { name: "Help home" })).toBeTruthy();
  });
});
