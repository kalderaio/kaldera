import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { AuditPage } from "./AuditPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const at = new Date().toISOString();
const EVENTS = [
  { at, service: "events", actor: "ana@example.org", via: "service:assistant", action: "catalogue.archive", target: "/v1/catalogues/c1/archive", detail: "" },
  { at, service: "new-service", actor: "ana@example.org", action: "thing.create", target: "things/1", detail: "" },
];

const INTACT = { status: "intact", checked_at: at, entries: 2, seq: 2, seal: "ab", found: 0, accepted: 0, problems: [] };

function mount(allowed: boolean, integrity: object = INTACT, recheck: object = integrity) {
  const asked: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input, "http://x");
    if (u.pathname.endsWith("/me/permissions"))
      return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed }))) });
    if (u.pathname === "/api/iam/v1/audit/integrity") return json(init?.method === "POST" ? recheck : integrity);
    if (u.pathname === "/api/iam/v1/audit") {
      asked.push(u.searchParams);
      const events = EVENTS.filter((e) => [e.service, null].includes(u.searchParams.get("service")));
      return json({ events, total: events.length, services: ["events", "new-service"], actors: ["ana@example.org"], actions: events.map((e) => e.action) });
    }
    return json({ events: [], total: 0 });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><AuditPage /></MemoryRouter>
    </QueryClientProvider>,
  );
  return asked;
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the audit page", () => {
  it("shows every service's changes and filters them on the server", async () => {
    const asked = mount(true);
    const table = await screen.findByRole("table", { name: "Activity in every service" });
    expect(within(table).getByText("Earthquakes and assessment")).toBeTruthy();
    expect(within(table).getByText("new-service")).toBeTruthy();
    expect(within(table).getByText("via service:assistant")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Service"), { target: { value: "events" } });
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Activity in every service" })).queryByText("new-service")).toBeNull());
    expect(asked.at(-1)!.get("service")).toBe("events");
    expect(screen.getByText("Archive catalogue")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "catalogue.archive" } });
    await waitFor(() => expect(asked.at(-1)!.get("action")).toBe("catalogue.archive"));
  });

  it("says whether the log was changed in the database, and checks again when asked", async () => {
    mount(true, INTACT, { ...INTACT, status: "broken", found: 23, problems: [{ kind: "changed", seq: 1204, at }, { kind: "end", seq: 1300 }] });
    await screen.findByText("Log intact");
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("23 entries were changed outside the platform");
    expect(within(alert).getByText(/Entry 1,204 was changed/)).toBeTruthy();
    expect(within(alert).getByText(/after 1,300, are gone/)).toBeTruthy();
    expect(within(alert).getByText("and 21 more")).toBeTruthy();
    expect(screen.queryByText("Log intact")).toBeNull();
  });

  it("keeps the trail from people who may not read it", async () => {
    const asked = mount(false);
    expect(await screen.findByRole("tab", { name: "Registry change log" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "All services" })).toBeNull();
    expect(asked).toEqual([]);
  });
});
