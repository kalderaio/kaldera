import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setToken } from "@openkaldera/sdk";
// The planner's mock API is a test fixture: it follows the contract the service implements.
import "./mock";
import { setMockActor } from "./mock/actor";
import { plannerStore } from "./mock/state";
import { BoardPage } from "./tasks/BoardPage";
import { TodayPage } from "./today/TodayPage";
import { PlanPage } from "./plans/PlanPage";
import { ListPage } from "./tasks/ListPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

function stub(allowed: (permission: string) => boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed(permission) }))) });
      if (u.pathname === "/api/device/v1/stations/status") return json({ stations: [], checked_at: new Date().toISOString() });
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
}

function mount(path: string, routes: [string, ReactNode][], user = "admin@kaldera.local") {
  setMockActor(user);
  const notify = vi.fn();
  const shell = {
    app: { id: "planner", basePath: "/planner" },
    user: { subject: user, principal: `user:${user}` },
    navigate: vi.fn(),
    notify,
  } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {routes.map(([p, el]) => (
              <Route key={p} path={p} element={el} />
            ))}
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return { notify, shell };
}

beforeEach(() => {
  setToken("test");
  plannerStore.reset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("planner pages", () => {
  it("quick add reads the line and creates the task", async () => {
    stub(() => true);
    const { notify } = mount("/planner", [["/planner", <TodayPage />]]);
    await screen.findByRole("list", { name: "Work at a glance" });
    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog", { name: "Quick add" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /^Task/ }), { target: { value: "Clean solar panel ST06 tomorrow @fajar !high" } });
    await within(dialog).findByText("Fajar Nugroho");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
    const t = plannerStore.get().tasks.find((x) => x.title === "Clean solar panel ST06")!;
    expect(t).toMatchObject({ priority: "high", assignees: ["fajar.nugroho@example.org"], stations: ["ST06"] });
  });

  it("moves a card on the board with its status menu", async () => {
    stub(() => true);
    const { notify } = mount("/planner/tasks/board", [["/planner/tasks/board", <BoardPage />]]);
    const move = await screen.findByRole("combobox", { name: "Status of Approve intern picking exercises" });
    fireEvent.change(move, { target: { value: "done" } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
    expect(plannerStore.get().tasks.find((x) => x.title === "Approve intern picking exercises")!.status).toBe("done");
  });

  it("refuses a move the rules forbid and says why", async () => {
    stub(() => true);
    const { notify } = mount("/planner/tasks/board", [["/planner/tasks/board", <BoardPage />]]);
    const move = await screen.findByRole("combobox", { name: "Status of Process baselines against the reference station" });
    fireEvent.change(move, { target: { value: "done" } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "error", content: expect.stringMatching(/blocked by unfinished tasks/) })));
  });

  it("a reviewer approves a proposed plan and the approval is recorded", async () => {
    stub(() => true);
    mount("/planner/plans/plan-edm-south", [["/planner/plans/:id", <PlanPage />]], "citra.wulandari@example.org");
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(plannerStore.get().plans.find((p) => p.id === "plan-edm-south")!.status).toBe("approved"));
    expect(plannerStore.get().plans.find((p) => p.id === "plan-edm-south")!.approved_by).toBe("citra.wulandari@example.org");
  });

  it("someone who may only read sees no way to change tasks", async () => {
    stub((p) => p.endsWith(".list"));
    mount("/planner/tasks", [["/planner/tasks", <ListPage />]], "viewer@kaldera.local");
    await screen.findByRole("link", { name: "Replace battery at ST03" });
    const newTask = screen.getByRole("button", { name: "New task" });
    await waitFor(() => expect(newTask.getAttribute("aria-disabled") ?? String(newTask.hasAttribute("disabled"))).toBe("true"));
    expect(screen.queryByRole("checkbox", { name: /^Select / })).toBeNull();
  });
});
