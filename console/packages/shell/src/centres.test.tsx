/**
 * The notification centre and the help centre in the real console frame: what they show, how they behave from the
 * keyboard, and no axe violations with either open.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axe from "axe-core";
import { defineApp, defineMessages } from "@openkaldera/app-sdk";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "./Console";
import { MemoryAppStore } from "./store";

const msgs = defineMessages("test.centres", {
  en: { appName: "Tremor watch", appDescription: "Watch tremor", sum: "Watch the tremor band.", q: "Why is it red?", a: "Because it is high." , act: "Zoom in" },
  id: { appName: "Pantau tremor", appDescription: "Pantau tremor", sum: "Pantau pita tremor.", q: "Mengapa merah?", a: "Karena tinggi.", act: "Perbesar" },
});

const config: ConsoleConfig = {
  region: { id: "id-obs1", name: "Main City" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  support: { name: "Platform team", email: "platform@office.example" },
  apps: [
    defineApp({
      id: "tremor",
      messages: msgs,
      category: "streams",
      layer: "streams",
      version: "1.0.0",
      routes: [{ path: "", element: <h1>Tremor</h1> }],
      help: { summary: "sum", topics: [{ title: "q", body: "a", pages: [""] }], shortcuts: [{ keys: ["+"], action: "act" }] },
    }),
  ],
};

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function respond(url: string): Response {
  const path = url.split("?")[0];
  if (path === "/api/iam/v1/me") return json({ subject: "ana@office.example", principal: "user:ana@office.example", kind: "user", apps: ["*"], expires_at: iso(-60) });
  if (path === "/api/events/v1/volcanoes") return json({ volcanoes: [{ id: "volcano1", display_name: "Volcano 1" }] });
  if (path === "/api/events/v1/alerts")
    return json({
      alerts: [
        { id: "a1", volcano: "volcano1", rule_id: "pdc", name: "//events.openkaldera.org/alerts/a1", display_name: "Pyroclastic density current", severity: "critical", measure: "count", types: ["AWANPANAS"], window_s: 600, threshold: 1, state: "firing", started_at: iso(2), updated_at: iso(2), value: 1, peak: 1 },
      ],
    });
  if (path === "/api/health/v1/health")
    return json({ at: iso(0), healthy: false, incidents: [], open: [{ key: "k1", root: { id: "LINK-A", kind: "link", layer: "connectivity" }, reason: "radio down", evidence: [], impacted: [], owner: "field", opened_at: iso(30), last_seen: iso(0) }], streams: [] });
  if (path === "/api/device/v1/stations/status")
    return json({ checked_at: iso(0), stations: [{ station_id: "ST04", status: "offline", last_seen: iso(90), pending_bytes: 0, desired_version: 1, sample_interval_ms: 1000 }] });
  // The live catalogue stream: open, heartbeats only.
  if (path === "/api/events/v1/events/stream")
    return new Response(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(": connected\n\n")) }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
  return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
}

function mount(path = "/tremor") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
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

async function violations(root: HTMLElement) {
  const r = await axe.run(root, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => respond(typeof input === "string" ? input : input instanceof URL ? input.pathname + input.search : input.url)));
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  cleanup();
  localStorage.clear();
  setToken("test-token");
});

describe("notification centre", () => {
  it("shows every source, counts unread with an urgent badge, filters, and marks read per person", async () => {
    mount();
    const bell = await screen.findByRole("button", { name: /Notifications, 3 unread, some urgent/ });
    fireEvent.click(bell);
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    const list = within(panel).getByRole("list", { name: "Notifications" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    // Newest first, each with its severity in words.
    const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toMatch(/^Critical.*Pyroclastic density current.*Activity alert/);
    expect(rows[1]).toMatch(/^Fault.*link LINK-A.*radio down/);
    expect(rows[2]).toMatch(/^Warning.*ST04.*Offline/);
    expect(within(list).getByRole("link", { name: /Pyroclastic/ }).getAttribute("href")).toBe("/picker/alerts");

    fireEvent.click(within(panel).getByRole("button", { name: /Alerts 1/ }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(panel).getByRole("button", { name: /Alerts 1/ }).getAttribute("aria-pressed")).toBe("true");

    expect(await violations(panel)).toEqual([]);

    fireEvent.click(within(panel).getByRole("button", { name: "Mark all read" }));
    await screen.findByRole("button", { name: "Notifications, none unread" });
    expect(Object.keys(localStorage)).toContain("kal.notifications.ana@office.example");

    // Escape closes and returns focus to the bell.
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Notifications, none unread" }));
  }, 30_000);

  it("a dismissed item stays dismissed", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Notifications, 3 unread/ }));
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    fireEvent.click(await within(panel).findByRole("button", { name: "Dismiss ST04" }));
    await waitFor(() => expect(within(panel).queryByText("ST04")).toBeNull());
    await screen.findByRole("button", { name: /Notifications, 2 unread/ });
  }, 30_000);
});

describe("help centre", () => {
  it("opens with ? and shows the app's help, shortcuts, runbooks and about; Escape closes it", async () => {
    mount();
    await screen.findByRole("heading", { level: 1, name: "Tremor" });
    fireEvent.keyDown(window, { key: "?" });
    const drawer = await screen.findByRole("dialog", { name: "Help" });
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(within(drawer).getByText("Watch the tremor band.")).toBeTruthy();
    expect(within(drawer).getByText("Why is it red?")).toBeTruthy();
    expect(within(drawer).getByText("Shortcuts in Tremor watch")).toBeTruthy();
    expect(within(drawer).getByText("Search apps, pages and stations")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "platform@office.example" })).toBeTruthy();
    expect(within(drawer).getByText(/Main City/)).toBeTruthy();
    // The repository's runbooks are bundled and open in the drawer.
    const runbook = await within(drawer).findByRole("button", { name: /Pilot acceptance/ });
    expect(await violations(drawer)).toEqual([]);
    fireEvent.click(runbook);
    await within(drawer).findByRole("button", { name: "Back to help" });
    expect(within(drawer).getByRole("heading", { level: 2 }).textContent).toMatch(/Pilot acceptance/);
    expect(await violations(drawer)).toEqual([]);

    fireEvent.keyDown(drawer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull());
  }, 30_000);

  it("shows the page's topics beside it, and remembers that they are open", async () => {
    localStorage.removeItem("kal.guide");
    const { unmount } = mount();
    const button = await screen.findByRole("button", { name: "How to read" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    const guide = screen.getByRole("complementary", { name: "How to read" });
    expect(within(guide).getByRole("heading", { level: 3, name: "Why is it red?" })).toBeTruthy();
    expect(await violations(guide)).toEqual([]);
    unmount();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Close how to read" }));
    expect(screen.queryByRole("complementary", { name: "How to read" })).toBeNull();
  }, 30_000);

  it("keeps Tab inside, and ? typed in a field does not open it", async () => {
    mount();
    const helpButton = await screen.findByRole("button", { name: "Help and documentation" });
    fireEvent.click(helpButton);
    const drawer = await screen.findByRole("dialog", { name: "Help" });
    const close = within(drawer).getByRole("button", { name: "Close help" });
    close.focus();
    fireEvent.keyDown(drawer, { key: "Tab", shiftKey: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull());

    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "?" });
    expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull();
    input.remove();
  }, 30_000);
});
