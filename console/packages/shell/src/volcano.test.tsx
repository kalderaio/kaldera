import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineApp, defineMessages } from "@openkaldera/app-sdk";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { addressFor } from "./frame/useVolcanoContext";
import { MemoryAppStore } from "./store";

const seen: string[] = [];
let where = "";
function Page({ name }: { name: string }) {
  const l = useLocation();
  where = l.pathname + l.search;
  seen.push(where);
  return <h1>{name}</h1>;
}
const messages = defineMessages("test.volcanoes", { en: { appName: "Gas", appDescription: "Gas" }, id: { appName: "Gas", appDescription: "Gas" } });
const config: ConsoleConfig = {
  region: { id: "r", name: "City" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  apps: [
    defineApp({
      id: "gas", messages, category: "applications", layer: "applications", version: "1.0.0", volcano: true,
      routes: [
        { path: "", element: <Page name="Overview" /> },
        { path: "campaigns/:id", element: <Page name="Campaign" /> },
        { path: "twin/:id", element: <Page name="Twin" />, volcano: "path" },
        { path: "import", element: <Page name="Import" />, volcano: false },
      ],
    }),
  ],
};

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const volcano = (id: string, name: string) => ({ id, display_name: name, gvp_number: "", country: "", type: "", placement: { kind: "redacted" }, classification: "internal" });

function stub(list: [string, string][], shortName = "") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/registry/v1/network") return json({ organization: { id: "o", display_name: "O" }, volcanoes: list.map(([id, name]) => volcano(id, name)) });
      if (shortName && u.pathname.startsWith("/api/iam/v1/settings")) return json({ version: 1, settings: { observatory: { name: "Sample Observatory", short_name: shortName } } });
      if (u.pathname === "/api/events/v1/activity-levels") return u.searchParams.get("volcano") === "v2" ? json({ current: { level: "siaga" } }) : json({ error: "forbidden" }, 403);
      return new Response("unavailable", { status: 503 });
    }),
  );
}

function mount(path: string, use = config) {
  seen.length = 0;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[path]}>
          <ConsoleApp config={use} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const TWO: [string, string][] = [["v1", "Volcano 1"], ["v2", "Volcano 2"]];
const button = (name: string) => screen.findByRole("button", { name: `Volcano: ${name}` });

beforeEach(() => {
  setToken("test-token");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("the top bar's volcano", () => {
  it("is a plain name with one volcano, and leaves the address alone", async () => {
    stub([["v1", "Volcano 1"]]);
    mount("/gas");
    expect(await within(await screen.findByRole("banner")).findByText("Volcano 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Volcano:/ })).toBeNull();
    expect(where).toBe("/gas");
  });

  it("opens the first volcano on a first visit, and the last one used after that, without loading another first", async () => {
    stub(TWO);
    mount("/gas");
    await button("Volcano 1");
    expect(where).toBe("/gas?volcano=v1");
    cleanup();
    localStorage.setItem("kal.volcano", "v2");
    sessionStorage.removeItem("kal.volcano");
    mount("/gas?range=7d");
    await button("Volcano 2");
    expect(new Set(seen)).toEqual(new Set(["/gas?range=7d&volcano=v2"]));
  });

  it("follows a link's volcano over the remembered one, and forgets one that is gone", async () => {
    stub(TWO);
    localStorage.setItem("kal.volcano", "v2");
    mount("/gas?volcano=v1");
    await button("Volcano 1");
    expect(sessionStorage.getItem("kal.volcano")).toBe("v1");
    cleanup();
    sessionStorage.setItem("kal.volcano", "gone");
    mount("/gas");
    await button("Volcano 1");
    await waitFor(() => expect(where).toBe("/gas?volcano=v1"));
  });

  it("lists alert levels where they may be read, and switches with the time window kept", async () => {
    stub(TWO);
    mount("/gas/campaigns/c1?volcano=v1&range=7d&sample=s1");
    await userEvent.click(await button("Volcano 1"));
    const menu = screen.getByRole("menu", { name: "Volcano" });
    expect(within(menu).getByRole("menuitemradio", { name: "Volcano 1" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(await within(menu).findByRole("menuitemradio", { name: /Volcano 2.*Alert level III, Siaga/ }));
    await button("Volcano 2");
    expect(where).toBe("/gas?range=7d&volcano=v2");
    expect(sessionStorage.getItem("kal.volcano")).toBe("v2");
  });

  it("searches a long list", async () => {
    stub(Array.from({ length: 12 }, (_, i): [string, string] => [`v${i + 1}`, `Volcano ${i + 1}`]));
    mount("/gas?volcano=v1");
    await userEvent.click(await button("Volcano 1"));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search volcanoes" }), "nowhere");
    expect(screen.getByText("No volcano matches")).toBeTruthy();
    await userEvent.clear(screen.getByRole("searchbox"));
    await userEvent.type(screen.getByRole("searchbox"), "volcano 12{Enter}");
    await button("Volcano 12");
    expect(where).toBe("/gas?volcano=v12");
  });

  it("stays in the bar on a phone, which has no assistant to make room for", async () => {
    stub(TWO);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    mount("/gas?volcano=v2");
    const name = await button("Volcano 2");
    expect(screen.getByRole("banner").contains(name)).toBe(true);
    expect(screen.getAllByRole("button", { name: /^Volcano:/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.getByRole("button", { name: "Help and documentation" })).toBeTruthy();
  });

  it("shares the bar on a phone with one More menu, which gives the focus back", async () => {
    stub(TWO);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    const helper = defineApp({ id: "helper", messages, category: "applications", layer: "applications", version: "1.0.0", routes: [{ path: "", element: <Page name="Helper" /> }], assistantPanel: () => <button type="button" data-autofocus>Ask away</button> });
    mount("/gas?volcano=v2", { ...config, apps: [...config.apps, helper] });
    const user = userEvent.setup();
    const more = await screen.findByRole("button", { name: "More" });
    const bar = screen.getByRole("banner");
    expect(within(bar).queryByRole("button", { name: "Help and documentation" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Assistant" })).toBeNull();
    expect(within(bar).getByRole("button", { name: /^Notifications/ })).toBeTruthy();
    await user.click(more);
    await user.click(screen.getByRole("menuitem", { name: "Assistant" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ask away" })));
    expect(screen.queryByRole("menu", { name: "More" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(more));
    await user.click(more);
    await user.click(screen.getByRole("menuitem", { name: "Help and documentation" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Help" })).getByRole("button", { name: "Close help" }));
    await waitFor(() => expect(document.activeElement).toBe(more));
    await user.click(more);
    const menu = screen.getByRole("menu", { name: "More" }).parentElement!;
    await user.click(within(menu).getByRole("button", { name: "Volcano: Volcano 2" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Volcano 1/ }));
    expect(where).toBe("/gas?volcano=v1");
    expect(screen.queryByRole("menu", { name: "More" })).toBeNull();
  });

  it("says so on a page that is not about one volcano", async () => {
    stub(TWO);
    mount("/gas/import");
    expect(await screen.findByText("All volcanoes")).toBeTruthy();
    expect(where).toBe("/gas/import");
  });
});

it("names the observatory in the top bar, or the product when no name is set", async () => {
  stub(TWO, "Sample");
  mount("/gas");
  const link = await screen.findByRole("link", { name: "Sample: Console home" });
  expect(link.textContent).toBe("Sample");
  cleanup();
  stub(TWO);
  mount("/gas");
  expect((await screen.findByRole("link", { name: "kaldera: Console home" })).textContent).toBe("kaldera");
});

it("replaces the volcano where the page's path carries it", () => {
  expect(addressFor("v2", "/twin/volcano/v1/models", "?at=x&days=30", "/twin", "volcano/:id/models", "path", [])).toBe("/twin/volcano/v2/models?days=30");
  expect(addressFor("v2", "/gas/campaigns/c1", "", "/gas", "campaigns/:id", true, ["", "campaigns"])).toBe("/gas/campaigns?volcano=v2");
  expect(addressFor("v2", "/lahar/flow/events/e1", "", "/lahar", "flow/events/:id", true, ["", "flow"])).toBe("/lahar/flow?volcano=v2");
});
