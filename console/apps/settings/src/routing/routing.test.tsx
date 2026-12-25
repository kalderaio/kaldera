import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { channelProblems, routeMatches, routingProblems, type RoutingDoc } from "../api/routing";
import { RoutingPage } from "./RoutingPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const DOC: RoutingDoc = {
  language: "en",
  console_url: "https://console.example.org",
  channels: { duty: { kind: "telegram", chat_id: "-100", secret: "duty-bot-token" } },
  routes: [{ name: "duty", severities: ["warning", "critical"], transitions: ["firing", "resolved"], channels: ["duty"] }],
};
const VOLCANO = { display_name: "Volcano One", timezone: "UTC", alerts: { rules: [{ id: "vt-swarm", display_name: "VT swarm", types: ["VTA"], measure: "count", window_s: 3600, threshold: 15, severity: "warning" }] } };

function stub(allowed: string[]) {
  const puts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (u.pathname === "/api/events/v1/alert-routing/settings") return json({ scopes: [{ scope: "routing", version: 3, updated_by: "admin@x", updated_at: "2026-12-01T00:00:00Z", note: "", doc: DOC }] });
      if (u.pathname === "/api/events/v1/settings") return json({ scopes: [{ scope: "v1", version: 1, updated_by: "r@x", updated_at: "2026-12-01T00:00:00Z", note: "", doc: VOLCANO }] });
      if (u.pathname === "/api/events/v1/alert-routing/settings/routing" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { doc: RoutingDoc };
        puts.push(body);
        return json({ scope: "routing", version: 4, updated_by: "admin@x", updated_at: "2026-12-02T00:00:00Z", note: "", doc: body.doc });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return puts;
}

function mount() {
  const shell = { app: { id: "settings", basePath: "/settings" }, user: { subject: "admin@x", principal: "user:admin@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={["/settings/alert-routing"]}>
          <RoutingPage />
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

describe("routing rules", () => {
  it("checks channels as the service does", () => {
    expect(channelProblems({ kind: "telegram", chat_id: "-1" })).toEqual(["problemSecretToken"]);
    expect(channelProblems({ kind: "webhook", secret: "../etc/passwd" })).toContain("problemSecretName");
    expect(channelProblems({ kind: "email", to: ["a@b.c"], from: "x@y.z", smtp: "mail:25", username: "u" })).toEqual(["problemPassword"]);
    expect(channelProblems({ kind: "slack", secret: "chat-url" })).toEqual([]);
    expect(routingProblems({ channels: { ok: { kind: "slack", secret: "u" } }, routes: [{ name: "r", channels: ["gone"] }] })).toEqual(["r"]);
  });

  it("matches routes on volcano, rule and severity; empty filters match all", () => {
    expect(routeMatches({ name: "a", channels: ["x"] }, "v1", "r", "info")).toBe(true);
    expect(routeMatches({ name: "a", channels: ["x"], volcanoes: ["v2"] }, "v1", "r", "info")).toBe(false);
    expect(routeMatches({ name: "a", channels: ["x"], severities: ["warning"] }, "v1", "r", "warning")).toBe(true);
  });
});

describe("routing page", () => {
  it("is for reviewers only", async () => {
    stub([]);
    mount();
    expect(await screen.findByText("Alert routing is for reviewers")).toBeTruthy();
  });

  it("draws the flow and saves a new channel by its secret's name", async () => {
    const puts = stub(["events.routing.read", "events.routing.update"]);
    mount();
    const flow = await screen.findByRole("figure", { name: "Who hears what" });
    await waitFor(() => expect(within(flow).getByText("VT swarm")).toBeTruthy());
    expect(within(flow).getAllByText("duty").length).toBe(2);
    fireEvent.click(screen.getByRole("tab", { name: "Channels" }));
    expect((screen.getByDisplayValue("duty-bot-token") as HTMLInputElement).value).toBe("duty-bot-token");

    fireEvent.click(screen.getByRole("button", { name: "Add channel" }));
    fireEvent.change(screen.getAllByRole("combobox", { name: "Kind" })[1]!, { target: { value: "slack" } });
    const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(saveButton.disabled || saveButton.getAttribute("aria-disabled") === "true").toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Routes" }));
    fireEvent.click(screen.getByRole("tab", { name: "Channels Fix" }));
    fireEvent.change(screen.getAllByLabelText("Secret holding the URL")[0]!, { target: { value: "ops-chat-url" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const doc = (puts[0] as { doc: RoutingDoc }).doc;
    expect(doc.channels?.["channel-2"]).toEqual({ kind: "slack", secret: "ops-chat-url" });
    expect(doc.channels?.duty).toEqual(DOC.channels!.duty);
  });
});
