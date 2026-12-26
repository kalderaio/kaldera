import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { BoardPage, NewBoardPage } from "./board/BoardPage";
import { BoardsPage } from "./list/BoardsPage";
import demo from "../../../src/test/fixtures/demo.json";
import { boardsApi, measurementsApi } from "./test/fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const NETWORK = (demo as Record<string, unknown>)["/api/registry/v1/network"];

function stub({ refuse = [] as string[], conflict = false, fail = "" } = {}) {
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input, "http://x");
    if (u.pathname === "/api/iam/v1/me/permissions")
      return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: !refuse.includes(permission) }))) });
    if (u.pathname === "/api/registry/v1/network") return json(NETWORK);
    if (init?.method && init.method !== "GET") {
      writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : {} });
      if (conflict) return json({ error: "changed since version 1" }, 409);
    }
    if (fail && u.pathname === fail) return json({ error: "out of order" }, 500);
    return boardsApi(input, init) ?? measurementsApi(input) ?? json({ error: "not found" }, 404);
  }));
  return writes;
}

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
function mount(path: string) {
  const shell = { app: { id: "correlate", basePath: "/correlate" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Where />
          <Routes>
            <Route path="/correlate" element={<BoardsPage />} />
            <Route path="/correlate/new" element={<NewBoardPage />} />
            <Route path="/correlate/boards/:id" element={<BoardPage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}
const lanes = () => screen.queryAllByRole("region", { name: /^Lane \d/ }).map((x) => x.getAttribute("aria-label"));
const loaded = () => waitFor(() => {
  expect(lanes().length).toBeGreaterThan(0);
  expect(document.querySelector("[data-loading=true]")).toBeNull();
}, { timeout: 10_000 });
const menu = async (button: string, item: string) => {
  fireEvent.click(screen.getByRole("button", { name: button }));
  fireEvent.click(within(await screen.findByRole("menu")).getByText(item));
};

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("boards", () => {
  it("lists the volcano's boards and the templates", async () => {
    stub();
    mount("/correlate");
    expect((await screen.findByRole("link", { name: "Tilt before the earthquakes" })).getAttribute("href")).toBe("/correlate/boards/brd-1?volcano=volcano1");
    expect(screen.getByRole("link", { name: "Use template Weekly comparison" })).toBeTruthy();
    expect((screen.getByRole("link", { name: "Use template Unrest overview" })).getAttribute("href")).toBe("/correlate/new?volcano=volcano1&template=overview");
    expect(screen.queryByRole("button", { name: "More for Weekly meeting" })).toBeNull();
  });

  it("deletes only after asking", async () => {
    const writes = stub();
    mount("/correlate");
    await screen.findByRole("link", { name: "Tilt before the earthquakes" });
    await menu("More for Tilt before the earthquakes", "Delete");
    expect(writes).toHaveLength(0);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes).toMatchObject([{ method: "DELETE", path: "/api/obslog/v1/boards/brd-1" }]));
  });
});

describe("a new board", () => {
  it("fills a template with the volcano's own stations and saves it", async () => {
    const writes = stub();
    mount("/correlate/new?volcano=volcano1&template=overview");
    await loaded();
    expect(lanes()).toEqual(["Lane 1: Earthquakes", "Lane 2: RSAM, ST01", "Lane 3: Tilt, ST01 radial", "Lane 4: SO₂ flux", "Lane 5: Radiative power"].map((x) => expect.stringContaining(x.split(": ")[0]!)));
    expect(lanes()[2]).toContain("ST01 radial");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Save this composition" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "My board" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/obslog/v1/boards", body: { kind: "board", title: "My board", volcano: "volcano1", shared: false } });
    await waitFor(() => expect(screen.getByTestId("where").textContent).toContain("/correlate/boards/brd-new"));
  });

  it("keeps a template without the volcano, its dates and notes", async () => {
    const writes = stub();
    mount("/correlate/boards/brd-1");
    await loaded();
    await menu("More", "Save as…");
    const dialog = await screen.findByRole("dialog", { name: "Save this composition" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Template" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toMatchObject({ kind: "template", volcano: "", spec: { notes: [], compare: null, range: { kind: "last", days: 90 } } });
  });

  it("starts empty and adds what is chosen; undo takes it away", async () => {
    stub();
    mount("/correlate/new?volcano=volcano1");
    fireEvent.click(await screen.findByRole("button", { name: "Add Tilt, ST01 radial" }, { timeout: 5000 }));
    await loaded();
    expect(lanes()).toEqual(["Lane 1: Tilt, ST01 radial"]);
    fireEvent.keyDown(window.document.body, { key: "z", ctrlKey: true });
    await waitFor(() => expect(lanes()).toEqual([]));
  });

  it("says what a template needs and the volcano does not have", async () => {
    stub({ refuse: ["gas.data.read"] });
    mount("/correlate/new?volcano=volcano1&template=pressure");
    await loaded();
    const said = await screen.findByText(/SO₂ flux: You may not read this measurement/);
    expect(said).toBeTruthy();
  });
});

describe("a saved board", () => {
  it("shows the relationship with its evidence", async () => {
    stub();
    mount("/correlate/boards/brd-1");
    await loaded();
    const panel = screen.getByRole("region", { name: "Relationship" });
    fireEvent.click(await within(panel).findByRole("button", { name: /^Use the strongest/ }));
    expect(await within(panel).findByText("They rise and fall together")).toBeTruthy();
    expect(Number(within(panel).getByRole("slider", { name: "Delay" }).getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    expect(within(panel).getByText("Moving together does not show that one causes the other.")).toBeTruthy();
  });

  it("reads values at the cursor and turns a span into a zoom or a note", async () => {
    stub();
    mount("/correlate/boards/brd-1");
    await loaded();
    const cursor = screen.getByRole("slider", { name: "Time cursor" });
    fireEvent.keyDown(cursor, { key: "Home" });
    expect(cursor.getAttribute("aria-valuetext")).toMatch(/20\d\d/);
    for (let i = 0; i < 9; i++) fireEvent.keyDown(cursor, { key: "ArrowRight", shiftKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    fireEvent.change(await screen.findByLabelText("What do you see here?"), { target: { value: "Quiet days" } });
    fireEvent.click(screen.getByRole("button", { name: "Keep note" }));
    expect((await screen.findAllByText("Quiet days")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Step" }).textContent).toContain("Hour"));
  });

  it("saves changes in place, and offers a copy when someone else changed it", async () => {
    const writes = stub({ conflict: true });
    mount("/correlate/boards/brd-1");
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Options for lane 2" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove lane" }));
    expect(await screen.findByText("Unsaved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Someone else changed this board")).toBeTruthy();
    expect(writes[0]).toMatchObject({ method: "PUT", path: "/api/obslog/v1/boards/brd-1", body: { version: 1 } });
  });

  it("keeps the other lanes when one source fails", async () => {
    stub({ fail: "/api/gas/v1/flux/daily" });
    mount("/correlate/boards/brd-1");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not be read: out of order"), { timeout: 10_000 });
    expect(lanes()).toHaveLength(4);
  }, 15_000);
});
