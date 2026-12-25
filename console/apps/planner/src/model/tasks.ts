import type { Task } from "../api/schemas";
import { addDays, daysBetween, monthStart, addMonths, weekStart, type Day } from "./dates";
import { PRIORITIES, TASK_KINDS, TASK_STATUSES, type Priority, type TaskKind, type TaskStatus } from "./domain";

export const DUE_WINDOWS = ["overdue", "today", "week", "next7", "month", "none"] as const;
export type DueWindow = (typeof DUE_WINDOWS)[number];

export const GROUPS = ["due", "none", "status", "assignee", "kind", "priority", "plan", "station"] as const;
export type GroupBy = (typeof GROUPS)[number];

export const SORTS = ["due", "priority", "updated", "title"] as const;
export type SortBy = (typeof SORTS)[number];

/** The filters every task view shares, kept in the URL so a view can be bookmarked or saved. "me" and "none" are assignee tokens. */
export type TaskFilter = {
  q: string;
  status: TaskStatus[];
  kind: TaskKind[];
  priority: Priority[];
  assignee: string[];
  station: string[];
  plan: string;
  due: DueWindow | "";
  group: GroupBy;
  sort: SortBy;
};

export const EMPTY_FILTER: TaskFilter = { q: "", status: [], kind: [], priority: [], assignee: [], station: [], plan: "", due: "", group: "due", sort: "due" };

/** The parameters a filter owns; a page keeps its others (the open task, the calendar's month) when the filter changes. */
const FILTER_PARAMS = ["q", "status", "kind", "priority", "assignee", "station", "plan", "due", "group", "sort"];

const pick = <T extends string>(vals: string[], allowed: readonly T[]) => vals.filter((v): v is T => (allowed as readonly string[]).includes(v));

export function parseFilter(p: URLSearchParams): TaskFilter {
  const due = p.get("due") ?? "";
  const group = p.get("group") ?? "due";
  const sort = p.get("sort") ?? "due";
  return {
    q: p.get("q") ?? "",
    status: pick(p.getAll("status"), TASK_STATUSES),
    kind: pick(p.getAll("kind"), TASK_KINDS),
    priority: pick(p.getAll("priority"), PRIORITIES),
    assignee: p.getAll("assignee").filter(Boolean),
    station: p.getAll("station").filter(Boolean),
    plan: p.get("plan") ?? "",
    due: (DUE_WINDOWS as readonly string[]).includes(due) ? (due as DueWindow) : "",
    group: (GROUPS as readonly string[]).includes(group) ? (group as GroupBy) : "due",
    sort: (SORTS as readonly string[]).includes(sort) ? (sort as SortBy) : "due",
  };
}

/** Only what differs from the defaults, so URLs and saved views stay short. */
export function filterToParams(f: TaskFilter): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  for (const k of ["status", "kind", "priority", "assignee", "station"] as const) for (const v of f[k]) p.append(k, v);
  if (f.plan) p.set("plan", f.plan);
  if (f.due) p.set("due", f.due);
  if (f.group !== "due") p.set("group", f.group);
  if (f.sort !== "due") p.set("sort", f.sort);
  return p;
}

export function withFilter(current: URLSearchParams, f: TaskFilter): URLSearchParams {
  const p = filterToParams(f);
  for (const [k, v] of current) if (!FILTER_PARAMS.includes(k)) p.append(k, v);
  return p;
}

/** How many filters narrow the list (grouping and sorting do not). */
export const activeFilters = (f: TaskFilter) =>
  [f.q, f.plan, f.due].filter(Boolean).length + f.status.length + f.kind.length + f.priority.length + f.assignee.length + f.station.length;

export const isOpen = (t: Pick<Task, "status">) => t.status !== "done";
export const isOverdue = (t: Pick<Task, "status" | "due">, todayDay: Day) => isOpen(t) && !!t.due && t.due < todayDay;

export function inDueWindow(t: Pick<Task, "due" | "status">, w: DueWindow, todayDay: Day): boolean {
  if (w === "none") return !t.due;
  if (!t.due) return false;
  switch (w) {
    case "overdue":
      return isOverdue(t, todayDay);
    case "today":
      return t.due === todayDay;
    case "week":
      return t.due >= weekStart(todayDay) && t.due <= addDays(weekStart(todayDay), 6);
    case "next7":
      return t.due >= todayDay && t.due <= addDays(todayDay, 7);
    case "month":
      return t.due >= monthStart(todayDay) && t.due < addMonths(monthStart(todayDay), 1);
  }
}

export function matchesFilter(t: Task, f: TaskFilter, me: string, todayDay: Day, extra?: (t: Task) => string): boolean {
  if (f.status.length && !f.status.includes(t.status)) return false;
  if (f.kind.length && !f.kind.includes(t.kind)) return false;
  if (f.priority.length && !f.priority.includes(t.priority)) return false;
  if (f.assignee.length) {
    const want = f.assignee.map((a) => (a === "me" ? me : a));
    const ok = want.some((a) => (a === "none" ? t.assignees.length === 0 : t.assignees.includes(a)));
    if (!ok) return false;
  }
  if (f.station.length && !f.station.some((s) => t.stations.includes(s))) return false;
  if (f.plan && t.plan_id !== f.plan) return false;
  if (f.due && !inDueWindow(t, f.due, todayDay)) return false;
  if (f.q) {
    const hay = `${t.title} ${t.description} ${t.stations.join(" ")} ${extra?.(t) ?? ""}`.toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/** The dates of a task moved to another due day: its start moves with it, so it takes as long as before. */
export function moveDue(t: Pick<Task, "start" | "due">, to: Day): { due: Day; start?: Day } {
  return t.start && t.due ? { due: to, start: addDays(t.start, daysBetween(t.due, to)) } : { due: to };
}

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
export const STATUS_RANK: Record<TaskStatus, number> = { blocked: 0, in_progress: 1, todo: 2, done: 3 };

export function sortTasks(tasks: Task[], by: SortBy): Task[] {
  const due = (t: Task) => t.due ?? "9999-12-31";
  const cmp: Record<SortBy, (a: Task, b: Task) => number> = {
    due: (a, b) => due(a).localeCompare(due(b)) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority],
    priority: (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || due(a).localeCompare(due(b)),
    updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
    title: (a, b) => a.title.localeCompare(b.title),
  };
  return [...tasks].sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || cmp[by](a, b));
}

/** Group keys of a task: a task with two assignees or stations is in both groups. */
export function groupKeys(t: Task, by: GroupBy, todayDay: Day): string[] {
  switch (by) {
    case "none":
      return [""];
    case "status":
      return [t.status];
    case "kind":
      return [t.kind];
    case "priority":
      return [t.priority];
    case "plan":
      return [t.plan_id];
    case "assignee":
      return t.assignees.length ? t.assignees : [""];
    case "station":
      return t.stations.length ? t.stations : [""];
    case "due":
      return [dueBucket(t, todayDay)];
  }
}

export const DUE_BUCKETS = ["overdue", "today", "this_week", "later", "no_date", "done"] as const;
export type DueBucket = (typeof DUE_BUCKETS)[number];

export function dueBucket(t: Pick<Task, "due" | "status">, todayDay: Day): DueBucket {
  if (t.status === "done") return "done";
  if (!t.due) return "no_date";
  if (t.due < todayDay) return "overdue";
  if (t.due === todayDay) return "today";
  if (t.due <= addDays(weekStart(todayDay), 6)) return "this_week";
  return "later";
}

export function groupTasks(tasks: Task[], by: GroupBy, todayDay: Day, order?: string[]): { key: string; tasks: Task[] }[] {
  const m = new Map<string, Task[]>();
  for (const k of order ?? []) m.set(k, []);
  for (const t of tasks) for (const k of groupKeys(t, by, todayDay)) m.set(k, [...(m.get(k) ?? []), t]);
  return [...m].filter(([, ts]) => ts.length > 0 || order).map(([key, ts]) => ({ key, tasks: ts }));
}

export const GROUP_ORDER: Partial<Record<GroupBy, readonly string[]>> = { status: TASK_STATUSES, kind: TASK_KINDS, priority: PRIORITIES, due: DUE_BUCKETS };

export function checklistProgress(t: Pick<Task, "checklist">): { done: number; total: number } {
  return { done: t.checklist.filter((c) => c.done).length, total: t.checklist.length };
}

/** Tasks this one waits for that are not done. */
export const openBlockers = (t: Task, byId: Map<string, Task>) => t.depends_on.map((d) => byId.get(d)).filter((x): x is Task => !!x && x.status !== "done");
