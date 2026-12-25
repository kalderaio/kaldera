import { beforeEach, describe, expect, it } from "vitest";
import { PLANNER_API } from "../api/client";
import { setMockActor } from "./actor";
import { plannerMockApi } from "./index";
import { plannerStore } from "./state";

const api = plannerMockApi({ latencyMs: 0 });
async function call(method: string, path: string, body?: unknown) {
  const res = await api.handle(`${PLANNER_API}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
const ADMIN = "admin@kaldera.local";

beforeEach(() => {
  plannerStore.reset();
  setMockActor(ADMIN);
});

describe("tasks", () => {
  it("validates new tasks", async () => {
    expect((await call("POST", "/tasks", {})).status).toBe(400);
    expect((await call("POST", "/tasks", { title: "x", kind: "nonsense" })).status).toBe(400);
    expect((await call("POST", "/tasks", { title: "x", assignees: ["stranger@example.com"] })).status).toBe(400);
    expect((await call("POST", "/tasks", { title: "x", start: "2026-12-10", due: "2026-12-01" })).status).toBe(400);
    expect((await call("POST", "/tasks", { title: "x", recurrence: { every: 1, unit: "week" } })).status).toBe(400);
    const ok = await call("POST", "/tasks", { title: "Check fence", stations: ["ST01"], due: "2026-12-10" });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ title: "Check fence", status: "todo", watchers: [ADMIN], created_by: ADMIN });
    expect(ok.body.name).toMatch(/^\/\/planner\.openkaldera\.org\/tasks\//);
  });

  it("refuses done while a dependency or a subtask is open, and refuses cycles", async () => {
    const a = (await call("POST", "/tasks", { title: "A" })).body;
    const b = (await call("POST", "/tasks", { title: "B", depends_on: [a.id] })).body;
    expect((await call("PATCH", `/tasks/${b.id}`, { status: "done" })).status).toBe(409);
    expect((await call("PATCH", `/tasks/${a.id}`, { depends_on: [b.id] })).status).toBe(409);
    await call("POST", "/tasks", { title: "A.1", parent_id: a.id });
    expect((await call("PATCH", `/tasks/${a.id}`, { status: "done" })).body.error).toMatch(/subtask/);
  });

  it("opens the next occurrence when a recurring task is done", async () => {
    const r = (await call("POST", "/tasks", { title: "Weekly check", due: "2026-12-01", start: "2026-11-30", recurrence: { every: 1, unit: "week" } })).body;
    await call("PATCH", `/tasks/${r.id}`, { status: "done" });
    const all = (await call("GET", "/tasks?q=Weekly%20check")).body.tasks;
    expect(all.map((t: { status: string; due: string; start: string }) => [t.status, t.due, t.start]).sort()).toEqual([["done", "2026-12-01", "2026-11-30"], ["todo", "2026-12-08", "2026-12-07"]]);
  });

  it("records activity, mentions and notifications on comments", async () => {
    const t = (await call("POST", "/tasks", { title: "Talk", assignees: ["bima.santoso@example.org"] })).body;
    const c = await call("POST", `/tasks/${t.id}/comments`, { body: "Can @ayu.lestari help?" });
    expect(c.body.comments[0].mentions).toEqual(["ayu.lestari@example.org"]);
    setMockActor("ayu.lestari@example.org");
    const n = (await call("GET", "/notifications")).body;
    expect(n.notifications[0]).toMatchObject({ kind: "mention", task_id: t.id, read: false });
    await call("POST", "/notifications/read");
    expect((await call("GET", "/notifications")).body.unread).toBe(0);
    setMockActor("bima.santoso@example.org");
    expect((await call("GET", "/notifications")).body.notifications.map((x: { kind: string }) => x.kind)).toEqual(expect.arrayContaining(["assigned", "comment"]));
  });

  it("logs time, never in the future", async () => {
    const t = (await call("POST", "/tasks", { title: "Work", estimate_hours: 4 })).body;
    expect((await call("POST", `/tasks/${t.id}/time`, { hours: 2.5 })).body.logged_hours).toBe(2.5);
    expect((await call("POST", `/tasks/${t.id}/time`, { hours: 1, day: "2999-01-01" })).status).toBe(400);
    expect((await call("POST", `/tasks/${t.id}/time`, { hours: 30 })).status).toBe(400);
  });

  it("bulk edits all or nothing, and deletes with subtasks", async () => {
    const a = (await call("POST", "/tasks", { title: "A" })).body;
    const c = (await call("POST", "/tasks", { title: "C" })).body;
    const b = (await call("POST", "/tasks", { title: "B", depends_on: [a.id, c.id] })).body;
    expect((await call("POST", "/tasks/bulk", { ids: [a.id, b.id], patch: { status: "done" } })).status).toBe(409);
    expect((await call("GET", `/tasks/${a.id}`)).body.status).toBe("todo");
    expect((await call("POST", "/tasks/bulk", { ids: [a.id, b.id], patch: { priority: "high" } })).body.tasks).toHaveLength(2);
    expect((await call("POST", "/tasks/bulk", { ids: [a.id], patch: { title: "x" } })).status).toBe(400);
    await call("POST", "/tasks", { title: "A.1", parent_id: a.id });
    expect((await call("DELETE", `/tasks/${a.id}`)).status).toBe(204);
    expect((await call("GET", "/tasks?q=A.1")).body.tasks).toEqual([]);
    expect((await call("GET", `/tasks/${b.id}`)).body.depends_on).toEqual([c.id]);
  });
});

describe("plans", () => {
  it("creates a plan from a template with its tasks and dependencies", async () => {
    const p = (await call("POST", "/plans", { title: "Campaign", start: "2027-01-04", template_id: "tpl-gnss-campaign", stations: ["ST01"] })).body;
    expect(p).toMatchObject({ status: "draft", end: "2027-01-18", kind: "gnss", progress: { tasks: 5, done: 0 } });
    const tasks = (await call("GET", `/tasks?plan=${p.id}`)).body.tasks;
    const occupy = tasks.find((t: { title: string }) => t.title.startsWith("Occupy"));
    expect(occupy.depends_on).toHaveLength(2);
    expect(occupy.stations).toEqual(["ST01"]);
  });

  it("follows the workflow and keeps the four-eyes rule", async () => {
    const p = (await call("POST", "/plans", { title: "EDM", start: "2027-01-04", end: "2027-01-08" })).body;
    expect((await call("POST", `/plans/${p.id}/approve`)).status).toBe(409);
    expect((await call("POST", `/plans/${p.id}/submit`)).body.error).toMatch(/objectives/);
    await call("PATCH", `/plans/${p.id}`, { objectives: "Measure lines" });
    expect((await call("POST", `/plans/${p.id}/submit`)).body.status).toBe("proposed");
    expect((await call("POST", `/plans/${p.id}/approve`)).status).toBe(403);
    setMockActor("citra.wulandari@example.org");
    expect((await call("POST", `/plans/${p.id}/reject`, {})).status).toBe(400);
    const approved = (await call("POST", `/plans/${p.id}/approve`, { comment: "Go" })).body;
    expect(approved).toMatchObject({ status: "approved", approved_by: "citra.wulandari@example.org", baseline_start: "2027-01-04", baseline_end: "2027-01-08" });
    setMockActor(ADMIN);
    await call("PATCH", `/plans/${p.id}`, { end: "2027-01-10" });
    expect((await call("GET", `/plans/${p.id}`)).body).toMatchObject({ end: "2027-01-10", baseline_end: "2027-01-08" });
    await call("POST", `/plans/${p.id}/start`);
    await call("POST", "/tasks", { title: "Open work", plan_id: p.id });
    expect((await call("POST", `/plans/${p.id}/complete`)).status).toBe(409);
    expect((await call("POST", `/plans/${p.id}/complete`, { force: true })).body.status).toBe("done");
    expect((await call("PATCH", `/plans/${p.id}`, { title: "x" })).status).toBe(409);
    expect((await call("DELETE", `/plans/${p.id}`)).status).toBe(409);
    expect((await call("POST", "/tasks", { title: "Late", plan_id: p.id })).status).toBe(409);
  });

  it("validates risks and deletes a draft with its tasks", async () => {
    const p = (await call("POST", "/plans", { title: "Gas", start: "2027-01-04", end: "2027-01-05" })).body;
    expect((await call("PATCH", `/plans/${p.id}`, { risks: [{ title: "SO2", likelihood: 6, impact: 2 }] })).status).toBe(400);
    expect((await call("PATCH", `/plans/${p.id}`, { risks: [{ title: "SO2", likelihood: 4, impact: 4 }] })).body.risks[0]).toMatchObject({ status: "open", likelihood: 4 });
    await call("POST", "/tasks", { title: "Bottles", plan_id: p.id });
    expect((await call("DELETE", `/plans/${p.id}`)).status).toBe(204);
    expect((await call("GET", `/tasks?q=Bottles`)).body.tasks).toEqual([]);
  });
});

describe("maintenance", () => {
  it("computes state, opens one task at a time, and records visits with on-time", async () => {
    const s = (await call("POST", "/maintenance", { station: "ST02", title: "Fence check", every: 1, unit: "month", last_done: "2026-01-01", checklist: ["Fence intact"], default_assignee: "fajar.nugroho@example.org" })).body;
    expect(s).toMatchObject({ next_due: "2026-02-01", state: "overdue" });
    expect((await call("POST", "/maintenance", { station: "ST02", title: "fence CHECK", every: 1 })).status).toBe(409);
    const t = (await call("POST", `/maintenance/${s.id}/task`)).body;
    expect(t).toMatchObject({ kind: "maintenance", schedule_id: s.id, assignees: ["fajar.nugroho@example.org"], priority: "high" });
    expect((await call("POST", `/maintenance/${s.id}/task`)).status).toBe(409);
    const done = (await call("POST", `/maintenance/${s.id}/done`, { results: [{ text: "Fence intact", ok: false }], notes: "Gap at the gate" })).body;
    expect(done.log[0]).toMatchObject({ on_time: false, due: "2026-02-01", task_id: t.id, results: [{ text: "Fence intact", ok: false }] });
    expect(done.open_task_id).toBe("");
    expect((await call("GET", `/tasks/${t.id}`)).body.status).toBe("done");
    expect((await call("POST", `/maintenance/${s.id}/done`, { day: "2026-03-01" })).status).toBe(400);
  });

  it("records the visit when the schedule's task is finished", async () => {
    const s = (await call("POST", "/maintenance", { station: "ST05", title: "Radio check", every: 6, unit: "month" })).body;
    expect(s.state).toBe("never");
    const t = (await call("POST", `/maintenance/${s.id}/task`)).body;
    await call("PATCH", `/tasks/${t.id}`, { status: "done" });
    const after = (await call("GET", `/maintenance/${s.id}`)).body;
    expect(after.log).toHaveLength(1);
    expect(after.state).toBe("ok");
  });
});

describe("people and views", () => {
  it("adds the caller to the directory and keeps absences valid", async () => {
    setMockActor("newcomer@example.org");
    const people = (await call("GET", "/people")).body.people;
    expect(people.find((p: { email: string }) => p.email === "newcomer@example.org")).toMatchObject({ display_name: "Newcomer" });
    setMockActor(ADMIN);
    expect((await call("POST", "/people/eka.putri@example.org/absences", { kind: "leave", from: "2026-12-10", to: "2026-12-01" })).status).toBe(400);
    const p = (await call("POST", "/people/eka.putri@example.org/absences", { kind: "leave", from: "2026-12-10", to: "2026-12-12" })).body;
    expect((await call("DELETE", `/people/eka.putri@example.org/absences/${p.absences[0].id}`)).status).toBe(204);
  });

  it("keeps saved views per person with unique names", async () => {
    const v = (await call("POST", "/views", { title: "ST03 work", query: "station=ST03" })).body;
    expect((await call("POST", "/views", { title: "st03 WORK", query: "" })).status).toBe(400);
    setMockActor("analyst@kaldera.local");
    expect((await call("GET", "/views")).body.views).toEqual([]);
    expect((await call("DELETE", `/views/${v.id}`)).status).toBe(404);
  });
});
