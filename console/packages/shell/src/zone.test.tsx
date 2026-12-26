import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineApp, defineMessages, formatDateTime, useT } from "@openkaldera/app-sdk";
import { setZoneChoice, setZoneContext } from "@openkaldera/i18n";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { MemoryAppStore } from "./store";

const messages = defineMessages("test.zone", { en: { appName: "Gas", appDescription: "Gas", at: "Sampled at {when}" }, id: { appName: "Gas", appDescription: "Gas", at: "Diambil pada {when}" } });
function Page() {
  const t = useT(messages);
  return <h1>{t("at", { when: formatDateTime("2026-12-05T20:30:00Z", { day: "numeric", hour: "2-digit", minute: "2-digit" }) })}</h1>;
}
const app = (id: string, volcano: boolean) => defineApp({ id, messages, category: "applications", layer: "applications", version: "1.0.0", volcano, routes: [{ path: "", element: <Page /> }] });
const config: ConsoleConfig = { region: { id: "r", name: "City" }, projects: [{ id: "dev", name: "Development" }], appStore: new MemoryAppStore(), apps: [app("gas", true), app("office", false)] };

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function mount(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[path]}>
          <ConsoleApp config={config} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setToken("test-token");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/registry/v1/network") return json({ organization: { id: "o", display_name: "O" }, volcanoes: [{ id: "v1", display_name: "Volcano 1", gvp_number: "", country: "", type: "", placement: { kind: "redacted" }, classification: "internal" }] });
      if (u.pathname === "/api/events/v1/volcanoes") return json({ volcanoes: [{ id: "v1", timezone: "Asia/Jayapura" }] });
      if (u.pathname.startsWith("/api/iam/v1/settings")) return json({ version: 1, settings: { observatory: { name: "Sample Observatory", short_name: "Sample" }, defaults: { time_zone: "Asia/Kolkata" } } });
      return new Response("unavailable", { status: 503 });
    }),
  );
});
afterEach(() => {
  cleanup();
  setZoneChoice("volcano");
  setZoneContext({ volcano: null, office: "UTC" });
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("the console's time zone", () => {
  it("is the volcano's on its pages, and every open time follows the choice in the preferences", async () => {
    mount("/gas");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/6.* 05:30/));
    const bar = screen.getByRole("banner");
    expect(within(bar).getByRole("button", { name: "Times are in WIT" })).toBeTruthy();
    await userEvent.click(within(bar).getByRole("button", { name: /account/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Preferences" }));
    const group = within(screen.getByRole("dialog", { name: "Preferences" })).getByRole("group", { name: "Show times in" });
    expect(within(group).getByRole<HTMLInputElement>("radio", { name: /Volcano's local time.*WIT/ }).checked).toBe(true);
    await userEvent.click(within(group).getByRole("radio", { name: /^UTC/ }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/5.* 20:30/);
    expect(within(bar).getByRole("button", { name: "Times are in UTC" })).toBeTruthy();
    expect(localStorage.getItem("kal.timezone")).toBe("utc");
  });

  it("sits with the theme and the language, which apply at once, and gives focus back to the account button", async () => {
    mount("/office");
    const account = await screen.findByRole("button", { name: /account/i });
    await userEvent.click(account);
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Preferences" }));
    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "Bahasa Indonesia" }));
    expect(screen.getByRole("dialog", { name: "Preferensi" })).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "English" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(account);
  });

  it("is the office's on pages about no volcano, and can be changed from the button that shows it", async () => {
    mount("/office");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/6.* 02:00/));
    const button = within(screen.getByRole("banner")).getByRole("button", { name: "Times are in UTC+05:30" });
    await userEvent.click(button);
    await userEvent.click(within(screen.getByRole("menu", { name: "Show times in" })).getByRole("menuitemradio", { name: /^UTC/ }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/5.* 20:30/);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
