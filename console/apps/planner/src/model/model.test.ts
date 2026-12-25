import { describe, expect, it } from "vitest";
import type { Person, Task } from "../api/schemas";
import { addDays, addMonths, daysBetween, monthGrid, weekStart, workingDays } from "./dates";
import { complianceByMonth, maintenanceState, nextDue, worstState } from "./maintenance";
import { mentionsIn, splitMentions } from "./mentions";
import { awaitingReview, criticalPath, planHealth, riskLevel } from "./plans";
import { parseQuickAdd } from "./quickAdd";
import { dueBucket, filterToParams, groupTasks, matchesFilter, moveDue, parseFilter, withFilter, EMPTY_FILTER } from "./tasks";
import { workload } from "./workload";
import { weeklyTrend } from "./reports";

const T = "2026-12-01"; // a Tuesday

function task(over: Partial<Task>): Task {
  return {
    name: "", id: "t", title: "Task", description: "", kind: "task", status: "todo", priority: "normal", assignees: [], watchers: [], start: null, due: null, stations: [], sites: [], assets: [], plan_id: "", schedule_id: "", parent_id: "",
    depends_on: [], milestone: false, estimate_hours: 0, logged_hours: 0, time_entries: [], checklist: [], links: [], comments: [], activity: [], recurrence: null, blocked_reason: "",
    created_at: "2026-11-20T09:00:00Z", created_by: "a@x", updated_at: "2026-11-20T09:00:00Z", completed_at: null, ...over,
  };
}

const people: Person[] = [
  { name: "", email: "bima.santoso@example.org", display_name: "Bima Santoso", team: "Instrumentation", title: "", capacity_hours: 40, absences: [] },
  { name: "", email: "admin@kaldera.local", display_name: "Demo Admin", team: "Instrumentation", title: "", capacity_hours: 40, absences: [{ id: "a", kind: "leave", from: "2026-12-02", to: "2026-12-03", note: "" }] },
];

describe("dates", () => {
  it("adds days and months across month ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-01", "2026-12-08")).toBe(7);
  });
  it("finds the week's Monday and a month's whole weeks", () => {
    expect(weekStart(T)).toBe("2026-11-30");
    const grid = monthGrid(T);
    expect(grid[0]).toBe("2026-11-30");
    expect(grid.length % 7).toBe(0);
    expect(grid).toContain("2026-12-31");
    expect(workingDays("2026-11-30", "2026-12-06")).toBe(5);
  });
});

describe("quick add", () => {
  const ctx = { today: T, people, me: "admin@kaldera.local", stations: ["ST01", "ST03"] };
  it("reads dates, people, priority, kind and stations", () => {
    const q = parseQuickAdd("Replace battery ST03 tomorrow @bima !high #repair", ctx);
    expect(q).toEqual({ title: "Replace battery ST03", due: "2026-12-02", assignees: ["bima.santoso@example.org"], priority: "high", kind: "repair", stations: ["ST03"] });
  });
  it("understands weekdays, relative days, day/month and Indonesian words", () => {
    expect(parseQuickAdd("Check fence friday", ctx).due).toBe("2026-12-04");
    expect(parseQuickAdd("Check fence in 3 days", ctx).due).toBe("2026-12-04");
    expect(parseQuickAdd("Check fence 24/12", ctx).due).toBe("2026-12-24");
    expect(parseQuickAdd("Cek pagar besok @saya", ctx)).toMatchObject({ title: "Cek pagar", due: "2026-12-02", assignees: ["admin@kaldera.local"] });
    expect(parseQuickAdd("Check fence next week", ctx).due).toBe("2026-12-07");
  });
  it("leaves unknown tokens in the title", () => {
    const q = parseQuickAdd("Email @nobody about !maybe #thing", ctx);
    expect(q.title).toBe("Email @nobody about !maybe #thing");
    expect(q.assignees).toEqual([]);
  });
});

describe("task filters", () => {
  it("round-trips through the URL, keeping only what differs", () => {
    const f = { ...EMPTY_FILTER, status: ["todo" as const, "blocked" as const], assignee: ["me"], due: "week" as const, group: "status" as const };
    const p = filterToParams(f);
    expect(p.toString()).toBe("status=todo&status=blocked&assignee=me&due=week&group=status");
    expect(parseFilter(p)).toEqual(f);
  });
  it("changes the filters without dropping the page's other parameters", () => {
    const next = withFilter(new URLSearchParams("status=done&cal=week&task=t1&group=kind"), { ...EMPTY_FILTER, status: ["todo"] });
    expect(Object.fromEntries(next)).toEqual({ status: "todo", cal: "week", task: "t1" });
  });
  it("moves a task to another day and keeps its length", () => {
    expect(moveDue(task({ start: "2026-12-01", due: "2026-12-04" }), "2026-12-02")).toEqual({ start: "2026-11-29", due: "2026-12-02" });
    expect(moveDue(task({ due: "2026-12-04" }), "2026-12-09")).toEqual({ due: "2026-12-09" });
    expect(moveDue(task({ start: "2026-12-01" }), "2026-12-09")).toEqual({ due: "2026-12-09" });
  });
  it("matches me, unassigned, due windows and words", () => {
    const mine = task({ assignees: ["admin@kaldera.local"], due: "2026-11-29", title: "Replace battery" });
    const f = parseFilter(new URLSearchParams("assignee=me&due=overdue&q=battery"));
    expect(matchesFilter(mine, f, "admin@kaldera.local", T)).toBe(true);
    expect(matchesFilter(task({}), parseFilter(new URLSearchParams("assignee=none")), "x", T)).toBe(true);
    expect(matchesFilter(mine, parseFilter(new URLSearchParams("due=today")), "x", T)).toBe(false);
  });
  it("buckets by due date and groups a shared task under each assignee", () => {
    expect(dueBucket(task({ due: "2026-11-30" }), T)).toBe("overdue");
    expect(dueBucket(task({ due: "2026-12-06" }), T)).toBe("this_week");
    expect(dueBucket(task({ due: "2026-12-06", status: "done" }), T)).toBe("done");
    const groups = groupTasks([task({ id: "a", assignees: ["x", "y"] })], "assignee", T);
    expect(groups.map((g) => g.key)).toEqual(["x", "y"]);
  });
});

describe("maintenance", () => {
  it("works out the next due date and the state", () => {
    expect(nextDue("2026-10-15", 1, "month")).toBe("2026-11-15");
    expect(nextDue(null, 1, "month")).toBeNull();
    expect(maintenanceState("2026-11-15", T)).toBe("overdue");
    expect(maintenanceState("2026-12-10", T)).toBe("due_soon");
    expect(maintenanceState("2027-01-30", T)).toBe("ok");
    expect(maintenanceState(null, T)).toBe("never");
    expect(worstState(["ok", "due_soon", "never"])).toBe("never");
  });
  it("counts on-time visits per month", () => {
    const m = complianceByMonth([{ day: "2026-12-01", on_time: true }, { day: "2026-11-10", on_time: false }, { day: "2026-11-20", on_time: true }], T, 3);
    expect(m.map((x) => [x.month, x.done, x.onTime])).toEqual([["2026-10-01", 0, 0], ["2026-11-01", 2, 1], ["2026-12-01", 1, 1]]);
  });
});

describe("plans", () => {
  it("finds the longest dependent chain", () => {
    const a = task({ id: "a", start: "2026-12-01", due: "2026-12-02" });
    const b = task({ id: "b", start: "2026-12-03", due: "2026-12-10", depends_on: ["a"] });
    const c = task({ id: "c", start: "2026-12-03", due: "2026-12-04", depends_on: ["a"] });
    const d = task({ id: "d", due: "2026-12-12", depends_on: ["b", "c"] });
    expect([...criticalPath([a, b, c, d])].sort()).toEqual(["a", "b", "d"]);
  });
  it("asks for a review only of plans someone else submitted last", () => {
    const plan = (id: string, status: string, ...by: string[]) => ({ id, status, reviews: by.map((b) => ({ action: "submit", by: b })) });
    const plans = [plan("theirs", "proposed", "b@x"), plan("mine", "proposed", "b@x", "me@x"), plan("resubmitted", "proposed", "me@x", "b@x"), plan("draft", "draft", "b@x")] as never;
    expect(awaitingReview(plans, "me@x").map((p) => p.id)).toEqual(["theirs", "resubmitted"]);
  });
  it("judges schedule health and risk levels", () => {
    const base = { start: "2026-11-01", end: "2026-12-31", progress: { tasks: 10, done: 1, overdue: 0, estimate_hours: 0, logged_hours: 0 } };
    expect(planHealth({ ...base, status: "in_progress" } as never, T)).toBe("at_risk");
    expect(planHealth({ ...base, status: "in_progress", end: "2026-11-30" } as never, T)).toBe("late");
    expect(planHealth({ ...base, status: "draft" } as never, T)).toBe("none");
    expect([riskLevel(4), riskLevel(6), riskLevel(12), riskLevel(20)]).toEqual(["low", "medium", "high", "critical"]);
  });
});

describe("workload", () => {
  it("spreads remaining estimates over working days and takes leave off capacity", () => {
    const w = workload(people, [task({ assignees: ["admin@kaldera.local", "bima.santoso@example.org"], start: T, due: "2026-12-04", estimate_hours: 16, logged_hours: 4 })], T, 2);
    const me = w.get("admin@kaldera.local")!;
    expect(me[0]!.hours).toBeCloseTo(6);
    expect(me[0]!.capacity).toBeCloseTo(24);
    expect(me[1]!.hours).toBe(0);
  });
});

describe("mentions and trends", () => {
  it("resolves @handles to people and splits text for display", () => {
    expect(mentionsIn("thanks @bima.santoso and @admin.", people)).toEqual(["bima.santoso@example.org", "admin@kaldera.local"]);
    expect(splitMentions("hi @bima.santoso!", people)).toEqual([{ text: "hi " }, { text: "@bima.santoso", email: "bima.santoso@example.org" }, { text: "!" }]);
  });
  it("counts created and completed per week", () => {
    const w = weeklyTrend([task({ created_at: "2026-11-24T00:00:00Z", status: "done", completed_at: "2026-12-01" }), task({ created_at: "2026-11-30T00:00:00Z" })], T, 2);
    expect(w.map((x) => [x.week, x.created, x.completed, x.open])).toEqual([["2026-11-23", 1, 0, 1], ["2026-11-30", 1, 1, 1]]);
  });
});
