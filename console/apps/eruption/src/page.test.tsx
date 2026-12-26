import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import { EruptionPage } from "./EruptionPage";
import { ALERT_ID, answers, ERUPTION_ID, type Scene } from "./test/fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const ANALYST = ["events.eruptions.declare", "events.eruptions.note", "events.assessments.write", "alarms.alarms.respond", "aviation.notices.create", "broadcast.messages.create"];
type Write = { method: string; path: string; body: unknown; ifMatch: string | null };

function mount(scene: Scene, o: { allowed?: string[]; fail?: Record<string, number>; data?: Record<string, unknown>; write?: (w: Write) => Response; path?: string } = {}) {
  const writes: Write[] = [];
  const data = answers(scene, Date.now());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: (o.allowed ?? ANALYST).includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const w = { method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null, ifMatch: new Headers(init.headers).get("If-Match") };
        writes.push(w);
        return o.write?.(w) ?? json({});
      }
      const status = o.fail?.[u.pathname];
      if (status) return json({ error: "no answer" }, status);
      const body = o.data?.[u.pathname] ?? data[u.pathname] ?? (demo as Record<string, unknown>)[u.pathname];
      return body === undefined ? json({ error: "not found" }, 404) : json(body);
    }),
  );
  const shell = { app: { id: "eruption", basePath: "/eruption" }, user: { subject: "ana@kaldera.local", principal: "user:ana@kaldera.local" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[o.path ?? "/eruption"]}>
          <EruptionPage />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return writes;
}

const heading = (name: RegExp) => screen.findByRole("heading", { level: 1, name }, { timeout: 8000 });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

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

describe("eruption page", () => {
  it("is there when nothing erupts", async () => {
    mount("quiet");
    await heading(/^No eruption at/);
    expect(await screen.findByText("Nothing is waiting for anyone.")).toBeTruthy();
    expect(screen.getByText(/The last one began/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Ground shaking/ })).toBeTruthy();
  });

  it("shows the eruption, what waits and what happened", async () => {
    mount("erupting");
    await heading(/is erupting$/);
    const waits = await screen.findByRole("region", { name: /Needs someone now/ });
    await waitFor(() => expect(within(waits).getAllByRole("listitem")).toHaveLength(3));
    expect(within(waits).getByText("Station ST03 stopped sending")).toBeTruthy();
    expect(within(waits).getByText("Not reviewed since the eruption began")).toBeTruthy();
    expect(screen.getByText("Two people stay in the office tonight")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Earthquakes per hour: .* 22$/ })).toBeTruthy();
  });

  it("lets a viewer look and offers them nothing to change", async () => {
    mount("proposed", { allowed: [] });
    await heading(/^No eruption at/);
    expect(screen.getByText("Has an eruption begun?")).toBeTruthy();
    for (const name of ["Declare an eruption", "Not an eruption", "Write in the log", "Add"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("only shows, on a screen in a room", async () => {
    mount("erupting", { path: "/eruption?wall=1" });
    await heading(/is erupting$/);
    expect(await screen.findByText("Station ST03 stopped sending", { selector: "span" })).toBeTruthy();
    expect(screen.getByText("Two people stay in the office tonight")).toBeTruthy();
    for (const name of ["End the eruption", "Write in the log", "Add", /^Acknowledge/, "Show on the whole screen"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("link", { name: "Change level" })).toBeNull();
  });

  it("opens the full-screen view", async () => {
    mount("quiet");
    fireEvent.click(await screen.findByRole("button", { name: "Show on the whole screen" }, { timeout: 8000 }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show on the whole screen" })).toBeNull());
  });

  it("asks about a critical alert, and declares only when a person does", async () => {
    const writes = mount("proposed");
    const ask = (await screen.findByText("Has an eruption begun?", undefined, { timeout: 8000 })).closest("div")!.parentElement!;
    expect(writes).toEqual([]);
    fireEvent.click(await within(ask).findByRole("button", { name: "Declare an eruption" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Declare an eruption" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const alert = (answers("proposed", Date.now())["/api/events/v1/eruptions"] as { proposals: { started_at: string }[] }).proposals[0]!;
    const body = writes[0]!.body as { began_at: string };
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/events/v1/eruptions", body: { volcano: "volcano1", alert_id: ALERT_ID, ended_at: null } });
    expect(Math.abs(Date.parse(body.began_at) - Date.parse(alert.started_at))).toBeLessThan(20_000);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("draws the hazard zones, and says so when they cannot be read", async () => {
    const path = "/api/events/v1/hazard-zones/volcano1";
    mount("quiet", { fail: { [path]: 500 } });
    expect(await screen.findByText("The hazard zones could not be loaded.", undefined, { timeout: 8000 })).toBeTruthy();
    cleanup();
    const box = [[100, -8], [101, -8], [101, -7], [100, -7], [100, -8]];
    mount("quiet", { data: { [path]: { scope: "volcano1", version: 1, updated_by: "r@x", updated_at: "2026-01-15T00:00:00Z", doc: { title: "Map", source: "Survey", issued: "2026-01-15", zones: [{ name: "Zone III", meaning: "", color: "#c62828", areas: [[box]] }] } } } });
    const toggle = await screen.findByRole("button", { name: "Hazard zones" }, { timeout: 8000 });
    expect(document.querySelectorAll("[data-hazard-zone]")).toHaveLength(1);
    expect(screen.getByText(/^Where flows could reach, not where they are now/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^ST01.*Zone III/ }).length).toBe(1);
    fireEvent.click(toggle);
    expect(document.querySelectorAll("[data-hazard-zone]")).toHaveLength(0);
  });

  it("dismisses the question", async () => {
    const writes = mount("proposed", { write: () => new Response(null, { status: 204 }) });
    fireEvent.click(await screen.findByRole("button", { name: "Not an eruption" }, { timeout: 8000 }));
    await waitFor(() => expect(writes.map((w) => w.path)).toEqual([`/api/events/v1/eruption-proposals/${ALERT_ID}/dismiss`]));
  });

  it("ends an eruption against the version that was read, and says when someone was faster", async () => {
    const writes = mount("erupting", { write: () => json({ error: "changed" }, 412) });
    fireEvent.click(await screen.findByRole("button", { name: "End the eruption" }, { timeout: 8000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "End the eruption" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/Someone changed this eruption/);
    expect(writes[0]).toMatchObject({ method: "PUT", path: `/api/events/v1/eruptions/${ERUPTION_ID}`, ifMatch: '"1"' });
    expect((writes[0]!.body as { ended_at: string }).ended_at).toBeTruthy();
  });

  it("does not declare without a time", async () => {
    const writes = mount("quiet");
    fireEvent.click(await screen.findByRole("button", { name: "Declare an eruption" }, { timeout: 8000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Began at/), { target: { value: "" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Declare an eruption" }));
    expect(await within(dialog).findByText("Give a date and time.")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("wants a reason before it takes an eruption back", async () => {
    const writes = mount("erupting");
    fireEvent.click(await screen.findByRole("button", { name: "Declared by mistake" }, { timeout: 8000 }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Take back this eruption" });
    fireEvent.click(submit);
    expect(await within(dialog).findByText("Give a reason.")).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "A landslide" } });
    fireEvent.click(submit);
    await waitFor(() => expect(writes[0]).toMatchObject({ path: `/api/events/v1/eruptions/${ERUPTION_ID}/withdraw`, body: { reason: "A landslide" } }));
  });

  it("keeps a line that could not be saved", async () => {
    let ok = false;
    const writes = mount("erupting", { write: () => (ok ? json({ id: "n9", at: new Date().toISOString(), kind: "decided", text: "x", author: "ana" }) : json({ error: "database is full" }, 500)) });
    const input = (await screen.findByLabelText("What did you see or decide?", undefined, { timeout: 8000 })) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Two people stay" } });
    fireEvent.click(screen.getByRole("radio", { name: "Decided" }));
    press("Add");
    expect((await screen.findByText(/Not saved/)).textContent).toContain("database is full");
    expect(input.value).toBe("Two people stay");
    ok = true;
    press("Add");
    await waitFor(() => expect(input.value).toBe(""));
    expect(writes[1]!.body).toEqual({ volcano: "volcano1", kind: "decided", text: "Two people stay" });
  });

  it.each([[500, /eruption record cannot be read now/], [403, /may not read the eruption record/]])("never says that nothing erupts when the record answers %s", async (status, why) => {
    mount("erupting", { fail: { "/api/events/v1/eruptions": status } });
    await heading(/eruption record not available$/);
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.queryByText(/No eruption at/)).toBeNull();
  });

  it("does not call the volcano without cameras when they cannot be read", async () => {
    mount("quiet", { fail: { "/api/live/v1/feeds": 500, "/api/data/v1/segments/streams": 500 } });
    expect(await screen.findByText("The cameras cannot be read now.", undefined, { timeout: 8000 })).toBeTruthy();
  });

  it("names the sources that are missing and never calls the list empty", async () => {
    mount("quiet", { fail: { "/api/alarms/v1/alarms": 500, "/api/obslog/v1/entries": 403 } });
    await heading(/^No eruption at/);
    expect(await screen.findByText("Not shown: logbook (not yours to read), alarms (not answering).")).toBeTruthy();
    expect(screen.getByText("Not checked: alarms (not answering).")).toBeTruthy();
    expect(screen.queryByText("Nothing is waiting for anyone.")).toBeNull();
  });
});
