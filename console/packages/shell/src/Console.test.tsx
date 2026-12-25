import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineApp, defineMessages } from "@openkaldera/app-sdk";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { MemoryAppStore } from "./store";

const msgs = (name: string, description: string) =>
  defineMessages(`test.${name}.${Math.random()}`, { en: { appName: name, appDescription: description || name }, id: { appName: name, appDescription: description || name } });


function Boom(): never {
  throw new Error("kaboom");
}

const config: ConsoleConfig = {
  region: { id: "id-obs1", name: "Main City" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  apps: [
    defineApp({
      id: "good",
      messages: msgs("Good app", "works"),
      category: "streams",
      layer: "streams",
      version: "1.0.0",
      routes: [
        { path: "", element: <h1>Good app home</h1> },
        { path: "detail/:id", element: <h1>Good app detail</h1> },
      ],
      navigation: [{ text: "Home", path: "" }],
    }),
    defineApp({
      id: "broken",
      messages: msgs("Broken app", "throws"),
      category: "applications",
      layer: "applications",
      version: "1.0.0",
      routes: [{ path: "", element: <Boom /> }],
    }),
  ],
};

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

describe("ConsoleApp", () => {
  beforeEach(() => {
    setToken("test-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows only the page in wall-display mode (?wall=1), with one link back", async () => {
    mount("/good?wall=1");
    expect(await screen.findByRole("heading", { name: "Good app home" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.getByRole("main").hasAttribute("data-wall")).toBe(true);
    expect(screen.getByRole("link", { name: "Leave wall display" }).getAttribute("href")).toBe("/good");
  });

  it("mounts an app's routes under its base path, with its navigation and breadcrumbs", async () => {
    mount("/good/detail/X1");
    expect(await screen.findByRole("heading", { name: "Good app detail" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Good app navigation" })).toBeTruthy();
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs.textContent).toContain("Console home");
    expect(crumbs.textContent).toContain("X1");
  });

  it("contains a crashing app: the error stays in its content area and the shell keeps working", async () => {
    mount("/broken");
    expect(await screen.findByRole("heading", { name: "Broken app stopped working" })).toBeTruthy();
    expect(screen.getByText("kaboom")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Services" })).toBeTruthy();
  });

  it("sends a signed-out user to sign-in", async () => {
    sessionStorage.clear();
    mount("/good");
    expect(await screen.findByRole("heading", { name: "Sign in to kaldera" })).toBeTruthy();
  });

  it("toggles the theme on the sign-in page, keeps it, and shows the copyright", async () => {
    sessionStorage.clear();
    localStorage.setItem("kal.theme", "light");
    mount("/sign-in");
    (await screen.findByRole("button", { name: "Switch to dark theme" })).click();
    expect(await screen.findByRole("button", { name: "Switch to light theme" })).toBeTruthy();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("kal.theme")).toBe("dark");
    screen.getByRole("button", { name: "Switch to light theme" }).click();
    expect(await screen.findByRole("button", { name: "Switch to dark theme" })).toBeTruthy();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(screen.getByRole("contentinfo").textContent).toBe(`© ${new Date().getFullYear()} kaldera · AGPL-3.0`);
    expect(screen.getByRole("link", { name: /GNU Affero General Public License/ }).getAttribute("href")).toContain("agpl-3.0");
    localStorage.removeItem("kal.theme");
  });

  it("shows one installation: no region picker, and no project until projects scope the data", async () => {
    localStorage.setItem("kal.region", "id-nat1");
    mount("/good");
    const bar = await screen.findByRole("banner");
    expect(within(bar).queryByText("Development")).toBeNull();
    // No email address in the bar itself: only the avatar, so it does not show on screen shares.
    expect(bar.textContent).not.toMatch(/@/);
    expect(within(bar).queryByRole("button", { name: /Project|Region/ })).toBeNull();
    expect(bar.textContent).not.toMatch(/Main City|Region/);
    expect(localStorage.getItem("kal.region")).toBeNull();
  });

  it("shows a project picker, without a region, when projects are turned on and there are several", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SessionProvider>
          <MemoryRouter initialEntries={["/good"]}>
            <ConsoleApp config={{ ...config, showProjects: true, projects: [...config.projects, { id: "ops", name: "Operations" }] }} />
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>,
    );
    const bar = await screen.findByRole("banner");
    expect(within(bar).getAllByRole("button", { name: "Project: Development" })).toHaveLength(2); // desktop and small-screen
    expect(within(bar).queryByRole("button", { name: /Region/ })).toBeNull();
  });

  it("shows not found for unknown paths and uninstalled external apps", async () => {
    mount("/ext/nothing-here");
    expect(await screen.findByText("Page not found")).toBeTruthy();
  });
});

describe("search", () => {
  beforeEach(() => {
    setToken("test-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("closes when Enter chooses a result, even when Enter opened it from the top bar", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    mount("/broken");
    const opener = (await screen.findAllByRole("button", { name: /search/i }))[0]!;
    opener.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    await user.keyboard("Good app");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Good app home" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("navigation drawer on small screens, keyboard only", () => {
  beforeEach(() => {
    setToken("test-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens from the Menu button, keeps Tab inside, closes on Escape and returns focus", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    mount("/good");
    await screen.findByRole("heading", { name: "Good app home" });
    const opener = screen.getByRole("button", { name: "Open navigation" });
    opener.focus();
    await user.keyboard("{Enter}");
    const drawer = await screen.findByRole("dialog", { name: "Navigation" });
    expect(drawer.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(drawer.contains(document.activeElement)).toBe(true);
    }
    expect(within(drawer).getByRole("link", { name: "Home" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
