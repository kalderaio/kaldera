/** The inbox page, and what the bell and app messages send to it, in the real console frame. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axe from "axe-core";
import { defineApp, defineMessages, useShell } from "@openkaldera/app-sdk";
import { SessionProvider, setToken } from "@openkaldera/sdk";
import { ConsoleApp, type ConsoleConfig } from "../Console";
import { readKey } from "../notifications";
import { MemoryAppStore } from "../store";

function Saver() {
  const { notify } = useShell();
  return <button onClick={() => notify({ type: "success", header: "Settings saved", content: "Version 4" })}>Save</button>;
}

const config: ConsoleConfig = {
  region: { id: "id-obs1", name: "Main City" },
  projects: [{ id: "dev", name: "Development" }],
  appStore: new MemoryAppStore(),
  apps: [
    defineApp({
      id: "tremor",
      messages: defineMessages("test.inbox", { en: { appName: "Tremor watch", appDescription: "Watch tremor" }, id: { appName: "Pantau tremor", appDescription: "Pantau tremor" } }),
      category: "streams",
      layer: "streams",
      version: "1.0.0",
      routes: [{ path: "", element: <Saver /> }],
    }),
  ],
};

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const alarm = { id: "al1", kind: "alarm", keys: ["alarm:al1", "alert:a1"], source: "events", severity: "critical", title: "Rockfall rate high", detail: "12 in 10 min", state: "cleared", at: ago(300), closed_at: ago(200), for_me: true, href: "/alarms/a/al1", read: false };
const message = { id: "m-12345678", kind: "message", keys: ["app:m-12345678"], source: "tremor", severity: "success", title: "Settings saved", detail: "", state: "", at: ago(400), closed_at: null, for_me: true, href: "/tremor", read: true };
const older = { ...alarm, id: "al0", keys: ["alarm:al0"], title: "Old gas alarm", read: true };

let gets: URLSearchParams[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
let down = false;

async function respond(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://console.test");
  const path = url.pathname;
  if (path === "/api/iam/v1/me") return json({ subject: "ana@office.example", principal: "user:ana@office.example", kind: "user", apps: ["*"], expires_at: ago(-60) });
  if (path === "/api/events/v1/volcanoes") return json({ volcanoes: [{ id: "volcano1", display_name: "Volcano 1" }] });
  if (path === "/api/events/v1/alerts")
    return json({ alerts: [{ id: "a1", volcano: "volcano1", rule_id: "r", name: "a1", display_name: "Rockfall rate high", severity: "critical", measure: "count", types: ["X"], window_s: 600, threshold: 1, state: "firing", started_at: ago(2), updated_at: ago(2), value: 1, peak: 1 }] });
  if (path.startsWith("/api/alarms/v1/inbox")) {
    if (down) return json({ error: "alarms is down" }, 500);
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return path.endsWith("/read") ? json({ unread: 0 }) : json(message, 201);
    }
    gets.push(url.searchParams);
    if (url.searchParams.get("q") === "gas") return json(url.searchParams.has("before") ? { items: [older], next: "", unread: 1, keep_days: 90 } : { items: [], next: "c9", unread: 1, keep_days: 90 });
    return json(url.searchParams.has("before") ? { items: [older], next: "", unread: 1, keep_days: 90 } : { items: [alarm, message], next: "c1", unread: 1, keep_days: 90 });
  }
  return json({ error: "not found" }, 404);
}

function mount(path: string) {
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

beforeAll(() => vi.stubGlobal("fetch", vi.fn(respond)));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  cleanup();
  localStorage.clear();
  setToken("test-token");
  gets = [];
  posts = [];
  down = false;
});

it("lists what ended with how it ended, loads older items and has no accessibility violations", async () => {
  const { container } = mount("/inbox");
  const list = await screen.findByRole("list", { name: "Inbox" });
  const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
  expect(rows[0]).toMatch(/Critical.*Unread.*Cleared.*For you.*Rockfall rate high.*Activity alerts.*ended/);
  expect(rows[1]).toMatch(/Done.*Settings saved.*Tremor watch/);
  expect(screen.getByText(/Items stay here for 90 days/)).toBeTruthy();
  const r = await axe.run(container, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.map((v) => v.id)).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Load older" }));
  await screen.findByText("Old gas alarm");
  expect(gets.at(-1)!.get("before")).toBe("c1");
  expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
});

it("marks one item and everything read, on the server and in the bell", async () => {
  mount("/inbox");
  await screen.findByRole("button", { name: /Notifications, 1 unread/ });
  fireEvent.click(await screen.findByRole("button", { name: "Mark as read: Rockfall rate high" }));
  await screen.findByRole("button", { name: "Mark as unread: Rockfall rate high" });
  expect(posts).toEqual([{ path: "/api/alarms/v1/inbox/read", body: { ids: ["al1"], read: true } }]);
  await screen.findByRole("button", { name: /Notifications, none unread/ });
  fireEvent.click(screen.getByRole("button", { name: "Mark as unread: Rockfall rate high" }));
  await screen.findByRole("button", { name: /Notifications, 1 unread/ });
});

it("filters on the server and keeps looking past an empty page", async () => {
  mount("/inbox");
  await screen.findByText("Rockfall rate high", { selector: "a[href='/alarms/a/al1']" });
  fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "alarm:gas" } });
  await waitFor(() => expect(gets.at(-1)!.toString()).toBe("kind=alarm&source=gas"));
  fireEvent.click(screen.getByRole("radio", { name: "Unread" }));
  await waitFor(() => expect(gets.at(-1)!.get("unread")).toBe("true"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search the inbox" }), { target: { value: "gas" } });
  await screen.findByText("Old gas alarm");
  expect(gets.at(-1)!.get("q")).toBe("gas");
  expect(gets.at(-1)!.get("before")).toBe("c9");
});

it("the bell tells the inbox what was read and links to it", async () => {
  mount("/tremor");
  fireEvent.click(await screen.findByRole("button", { name: /Notifications, 1 unread/ }));
  const panel = await screen.findByRole("dialog", { name: "Notifications" });
  fireEvent.click(within(panel).getByRole("button", { name: "Mark all read" }));
  await waitFor(() => expect(posts).toEqual([{ path: "/api/alarms/v1/inbox/read", body: { ids: ["alert:a1"], read: true } }]));
  fireEvent.click(within(panel).getByRole("link", { name: "Open inbox" }));
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
});

it("keeps every app message with its app and page", async () => {
  mount("/tremor");
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.path).toBe("/api/alarms/v1/inbox/messages");
  expect(posts[0]!.body).toMatchObject({ type: "success", title: "Settings saved", detail: "Version 4", app: "tremor", href: "/tremor" });
  expect(posts[0]!.body.id).toMatch(/^m-[a-z0-9-]{8,64}$/);
});

it("when the service is down the page says so, and messages and the bell still work", async () => {
  down = true;
  mount("/inbox");
  await screen.findByText("alarms is down");
  cleanup();
  mount("/tremor");
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await screen.findByText("Settings saved");
  fireEvent.click(await screen.findByRole("button", { name: /Notifications, 2 unread/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));
  await screen.findByRole("button", { name: /Notifications, none unread/ });
  expect(JSON.parse(localStorage.getItem(readKey("ana@office.example"))!).seenAt).toBeGreaterThan(0);
});
