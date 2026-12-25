import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setToken } from "@openkaldera/sdk";
import "./mock";
import { setMockActor } from "./mock/actor";
import { plannerStore } from "./mock/state";
import { app } from "./index";
import { MaintenancePage } from "./maintenance/MaintenancePage";
import { BoardPage } from "./tasks/BoardPage";
import { ListPage } from "./tasks/ListPage";
import { TodayPage } from "./today/TodayPage";

const ME = "admin@kaldera.local";
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function Url() {
  const l = useLocation();
  return <output data-testid="url">{l.pathname + l.search}</output>;
}
const url = () => new URL(screen.getByTestId("url").textContent!, "http://x");

function mount(path: string, element: ReactNode, { large = true } = {}) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: large && query.includes("min-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  const shell = { app: { id: "planner", basePath: "/planner" }, user: { subject: ME, principal: `user:${ME}` }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Url />
          <Routes>
            <Route path={path.split("?")[0]} element={element} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

const openedTitle = () => panel()?.querySelector("h2")?.textContent;
const panel = () => screen.queryByLabelText("Open task", { selector: "aside" });
const taskLinks = () => [...document.querySelectorAll<HTMLAnchorElement>('li a[href^="/planner/tasks/"]')].filter((a) => !a.closest("aside") && plannerStore.get().tasks.some((x) => x.id === idOf(a)));
const idOf = (a: HTMLAnchorElement) => decodeURIComponent(a.getAttribute("href")!.split("/").pop()!);
const press = (key: string, target: Element = document.body) => fireEvent.keyDown(target, { key });
const peeked = () => url().searchParams.get("task");

beforeEach(() => {
  setToken("test");
  setMockActor(ME);
  plannerStore.reset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (u.pathname === "/api/device/v1/stations/status") return json({ stations: [], checked_at: new Date().toISOString() });
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the task beside the page", () => {
  it("opens from a link, keeps the list and its filters, and closes with Escape", async () => {
    mount("/planner/tasks?status=todo", <ListPage />);
    await waitFor(() => expect(taskLinks().length).toBeGreaterThan(2));
    const link = taskLinks()[1]!;
    fireEvent.click(link);
    await waitFor(() => expect(openedTitle()).toBe(plannerStore.get().tasks.find((x) => x.id === idOf(link))!.title));
    expect(url().pathname + url().search).toBe(`/planner/tasks?status=todo&task=${encodeURIComponent(idOf(link))}`);
    expect(link.isConnected && link.getAttribute("aria-current")).toBe("true");
    press("Escape");
    await waitFor(() => expect(panel()).toBeNull());
    expect(url().search).toBe("?status=todo");
  });

  it("steps through the page's tasks with J and K and stops at the ends", async () => {
    mount("/planner/tasks", <ListPage />);
    await waitFor(() => expect(taskLinks().length).toBeGreaterThan(2));
    // The page announces its order in an effect, which may not have run when the rows appear.
    await act(async () => {});
    const ids = taskLinks().map(idOf);
    press("j");
    await waitFor(() => expect(peeked()).toBe(ids[0]));
    press("j");
    await waitFor(() => expect(peeked()).toBe(ids[1]));
    press("k");
    await waitFor(() => expect(peeked()).toBe(ids[0]));
    press("k");
    expect(peeked()).toBe(ids[0]);
  });

  it("leaves the keys alone while someone types", async () => {
    mount("/planner/tasks", <ListPage />);
    await waitFor(() => expect(taskLinks().length).toBeGreaterThan(2));
    press("j", screen.getByLabelText("Search tasks"));
    expect(peeked()).toBeNull();
  });

  it("opens the task named in the address", async () => {
    mount("/planner/tasks?task=task-radio-st05", <ListPage />);
    const title = plannerStore.get().tasks.find((x) => x.id === "task-radio-st05")!.title;
    await waitFor(() => expect(openedTitle()).toBe(title));
  });

  it("goes to the task's page on a small screen", async () => {
    mount("/planner/tasks", <ListPage />, { large: false });
    await waitFor(() => expect(taskLinks().length).toBeGreaterThan(2));
    const id = idOf(taskLinks()[0]!);
    fireEvent.click(taskLinks()[0]!);
    await waitFor(() => expect(url().pathname).toBe(`/planner/tasks/${encodeURIComponent(id)}`));
    expect(panel()).toBeNull();
  });

  it("opens a shared panel link as the task's page on a small screen", async () => {
    mount("/planner/tasks?task=task-radio-st05", <ListPage />, { large: false });
    await waitFor(() => expect(url().pathname).toBe("/planner/tasks/task-radio-st05"));
  });
});

describe("the list", () => {
  it("keeps the open task when a filter changes", async () => {
    mount("/planner/tasks?task=task-radio-st05", <ListPage />);
    await waitFor(() => expect(taskLinks().length).toBeGreaterThan(2));
    fireEvent.click(within(screen.getAllByRole("group", { name: "Status" }).find((g) => !g.closest("aside"))!).getByRole("button", { name: "To do" }));
    await waitFor(() => expect(url().searchParams.getAll("status")).toEqual(["todo"]));
    expect(peeked()).toBe("task-radio-st05");
  });

  it("folds finished tasks until they are asked for", async () => {
    mount("/planner/tasks", <ListPage />);
    const done = await screen.findByRole("region", { name: "Done" });
    const fold = within(done).getByRole("button", { name: /^Done/ });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(within(done).queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(within(done).queryAllByRole("link").length).toBeGreaterThan(0);
  });
});

describe("changing a status", () => {
  it("asks why before it marks a task blocked", async () => {
    const title = "Approve intern picking exercises";
    const saved = () => plannerStore.get().tasks.find((x) => x.title === title)!;
    const before = saved().status;
    mount("/planner/tasks/board", <BoardPage />);
    fireEvent.change(await screen.findByLabelText(`Status of ${title}`), { target: { value: "blocked" } });
    const dialog = await screen.findByRole("dialog", { name: "Mark as blocked" });
    expect(saved().status).toBe(before);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Waiting for the exercises" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark blocked" }));
    await waitFor(() => expect(saved()).toMatchObject({ status: "blocked", blocked_reason: "Waiting for the exercises" }));
  });
});

describe("today", () => {
  it("shows each task once and finishes one in place", async () => {
    mount("/planner?scope=all", <TodayPage />);
    await waitFor(() => expect(taskLinks().filter((a) => a.closest("section section")).length).toBeGreaterThan(3));
    const ids = taskLinks().filter((a) => a.closest("section section")).map(idOf);
    expect(new Set(ids).size).toBe(ids.length);
    const [button] = screen.getAllByLabelText(/^Mark .* done$/);
    const id = idOf(button!.closest("li")!.querySelector('a[href^="/planner/tasks/"]')!);
    const status = () => plannerStore.get().tasks.find((x) => x.id === id)!.status;
    expect(status()).not.toBe("done");
    fireEvent.click(button!);
    await waitFor(() => expect(status()).toBe("done"));
    await waitFor(() => expect(taskLinks().map(idOf)).not.toContain(id));
  });
});

describe("maintenance", () => {
  it("narrows the schedules to a state and back", async () => {
    mount("/planner/maintenance", <MaintenancePage />);
    const strip = await screen.findByRole("list", { name: "Maintenance at a glance" });
    const overdue = within(strip).getByRole("button", { name: /^Overdue/ });
    const wanted = plannerStore.get().schedules.length;
    fireEvent.click(overdue);
    await waitFor(() => expect(url().searchParams.get("state")).toBe("overdue"));
    expect(overdue.getAttribute("aria-pressed")).toBe("true");
    const shown = [...document.querySelectorAll('a[href^="/planner/maintenance/"]')];
    expect(shown).toHaveLength(Number(overdue.textContent!.match(/\d+/)![0]));
    expect(shown.length).toBeLessThan(wanted);
    fireEvent.click(overdue);
    await waitFor(() => expect(url().searchParams.has("state")).toBe(false));
  });
});

it("keeps old links to the roadmap working", () => {
  expect(app.redirects).toContainEqual({ from: "/planner/roadmap", to: "/planner/plans/roadmap" });
  expect(app.routes.map((r) => r.path)).toContain("plans/roadmap");
});

describe("profile pictures", () => {
  it("show for the people who have one, and initials for the others", async () => {
    const base = globalThis.fetch;
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/avatars") {
        asked.push(...u.searchParams.getAll("email"));
        return json({ versions: { [ME]: 7 } });
      }
      if (u.pathname.endsWith("/avatar")) return new Response("jpeg", { headers: { "Content-Type": "image/jpeg" } });
      return base(input, init);
    }));
    URL.createObjectURL = vi.fn(() => "blob:picture");
    mount("/planner/tasks", <ListPage />);
    await waitFor(() => expect(document.querySelector('img[src="blob:picture"]')).not.toBeNull());
    const mine = document.querySelector('img[src="blob:picture"]')!.parentElement!;
    expect(mine.title).toBe("Demo Admin");
    expect(mine.textContent).toBe("Demo Admin");
    expect(screen.getAllByTitle("Bima Santoso")[0]!.querySelector("img")).toBeNull();
    expect(new Set(asked).size).toBe(asked.length);
  });
});
