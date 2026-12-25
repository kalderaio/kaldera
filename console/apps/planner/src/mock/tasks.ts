import { mockId, reply, resourceName, type MockApi } from "@openkaldera/sdk";
import type { Task } from "../api/schemas";
import { addInterval } from "../model/maintenance";
import { INTERVAL_UNITS, PRIORITIES, TASK_KINDS, TASK_STATUSES } from "../model/domain";
import { mentionsIn } from "../model/mentions";
import { addDays, daysBetween } from "../model/dates";
import {
  actor, asBody, bad, checkPeople, conflict, dayField, findPlan, findSchedule, findTask, notify, nowIso, number, oneOf, strings, text, todayDay, type Body,
} from "./common";
import { plannerStore, type PlannerState } from "./state";

const FIELDS = ["title", "description", "kind", "status", "priority", "assignees", "watchers", "start", "due", "stations", "plan_id", "schedule_id", "parent_id", "depends_on", "milestone", "estimate_hours", "checklist", "links", "recurrence", "blocked_reason"];

function log(t: Task, kind: string, from = "", to = "") {
  t.activity.push({ id: mockId("a"), at: nowIso(), by: actor(), kind, from, to });
}

/** Whether following depends_on from `from` reaches `target`. */
function reaches(s: PlannerState, from: string, target: string, seen = new Set<string>()): boolean {
  if (from === target) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  const t = s.tasks.find((x) => x.id === from);
  return !!t && t.depends_on.some((d) => reaches(s, d, target, seen));
}

/** Applies validated fields from a create or patch body to t. */
function apply(s: PlannerState, t: Task, b: Body, isNew: boolean) {
  for (const k of Object.keys(b)) if (!FIELDS.includes(k)) bad(`unknown field ${k}`);
  const title = text(b, "title", { required: isNew, max: 200 });
  if (title !== undefined) {
    if (!title) bad("title is required");
    if (!isNew && title !== t.title) log(t, "title", t.title, title);
    t.title = title;
  }
  const description = text(b, "description", { max: 10_000 });
  if (description !== undefined) t.description = description;
  const kind = oneOf(b, "kind", TASK_KINDS);
  if (kind) t.kind = kind;
  const priority = oneOf(b, "priority", PRIORITIES);
  if (priority && priority !== t.priority) {
    if (!isNew) log(t, "priority", t.priority, priority);
    t.priority = priority;
  }
  const assignees = strings(b, "assignees");
  if (assignees) {
    checkPeople(s, assignees, "assignees");
    const added = assignees.filter((a) => !t.assignees.includes(a));
    if (!isNew && (added.length || assignees.length !== t.assignees.length)) log(t, "assignees", t.assignees.join(","), assignees.join(","));
    t.assignees = assignees;
    t.watchers = [...new Set([...t.watchers, ...added])];
    notify(s, added, { kind: "assigned", task_id: t.id, title: t.title });
  }
  const watchers = strings(b, "watchers");
  if (watchers) {
    checkPeople(s, watchers, "watchers");
    t.watchers = watchers;
  }
  const start = dayField(b, "start");
  if (start !== undefined) t.start = start;
  const due = dayField(b, "due");
  if (due !== undefined) {
    if (!isNew && due !== t.due) log(t, "due", t.due ?? "", due ?? "");
    t.due = due;
  }
  if (t.start && t.due && t.start > t.due) bad("start is after due");
  const stations = strings(b, "stations");
  if (stations) t.stations = stations;
  if (b.plan_id !== undefined) {
    const pid = text(b, "plan_id") ?? "";
    if (pid) {
      const p = findPlan(s, pid);
      if (p.status === "done" || p.status === "cancelled") conflict("the plan is closed: reopen it to add tasks");
    }
    t.plan_id = pid;
  }
  if (b.schedule_id !== undefined) {
    const sid = text(b, "schedule_id") ?? "";
    if (sid) findSchedule(s, sid);
    t.schedule_id = sid;
  }
  if (b.parent_id !== undefined) {
    const parent = text(b, "parent_id") ?? "";
    if (parent) {
      if (parent === t.id) bad("a task cannot be its own parent");
      const p = findTask(s, parent);
      if (p.parent_id) bad("subtasks cannot have subtasks");
      if (s.tasks.some((x) => x.parent_id === t.id)) bad("a task with subtasks cannot become a subtask");
    }
    t.parent_id = parent;
  }
  const deps = strings(b, "depends_on");
  if (deps) {
    for (const d of deps) {
      findTask(s, d);
      if (d === t.id) bad("a task cannot depend on itself");
      if (reaches(s, d, t.id)) conflict("this dependency would make a cycle");
    }
    t.depends_on = deps;
  }
  if (b.milestone !== undefined) {
    if (typeof b.milestone !== "boolean") bad("milestone must be true or false");
    t.milestone = b.milestone as boolean;
  }
  const est = number(b, "estimate_hours", 0, 1000);
  if (est !== undefined) t.estimate_hours = est;
  if (b.checklist !== undefined) {
    if (!Array.isArray(b.checklist) || b.checklist.length > 100) bad("checklist must be a list of at most 100 items");
    t.checklist = (b.checklist as Body[]).map((c) => {
      const item = asBody(c);
      const txt = text(item, "text", { required: true, max: 300 })!;
      return { id: typeof item.id === "string" && item.id ? item.id : mockId("ci"), text: txt, done: item.done === true };
    });
  }
  if (b.links !== undefined) {
    if (!Array.isArray(b.links) || b.links.length > 50) bad("links must be a list of at most 50 links");
    t.links = (b.links as Body[]).map((l) => {
      const item = asBody(l);
      const url = text(item, "url", { required: true, max: 2000 })!;
      if (!/^https?:\/\/\S+$/.test(url)) bad("a link must be an http or https URL");
      return { id: typeof item.id === "string" && item.id ? item.id : mockId("l"), title: text(item, "title", { max: 200 }) || url, url };
    });
  }
  if (b.recurrence !== undefined) {
    if (b.recurrence === null) t.recurrence = null;
    else {
      const r = asBody(b.recurrence);
      t.recurrence = { every: number(r, "every", 1, 365) ?? bad("recurrence.every is required"), unit: oneOf(r, "unit", INTERVAL_UNITS) ?? bad("recurrence.unit is required") };
    }
  }
  if (t.recurrence && !t.due) bad("a recurring task needs a due date");
  const reason = text(b, "blocked_reason", { max: 1000 });
  if (reason !== undefined) t.blocked_reason = reason;
  const status = oneOf(b, "status", TASK_STATUSES);
  if (status && status !== t.status) setStatus(s, t, status, isNew);
}

function setStatus(s: PlannerState, t: Task, status: Task["status"], isNew: boolean) {
  if (status === "done") {
    const open = t.depends_on.map((d) => s.tasks.find((x) => x.id === d)).filter((x) => x && x.status !== "done");
    if (open.length) conflict(`blocked by unfinished tasks: ${open.map((x) => x!.title).join("; ")}`);
    const subs = s.tasks.filter((x) => x.parent_id === t.id && x.status !== "done");
    if (subs.length) conflict(`${subs.length} subtask(s) are not done yet`);
  }
  if (!isNew) log(t, "status", t.status, status);
  const was = t.status;
  t.status = status;
  if (status !== "blocked") t.blocked_reason = "";
  if (status === "done") {
    t.completed_at = todayDay();
    if (was !== "done") onDone(s, t);
  } else t.completed_at = null;
}

/** Completing a task records its schedule's visit and opens the next occurrence of a recurring task. */
function onDone(s: PlannerState, t: Task) {
  if (t.schedule_id) {
    const sch = s.schedules.find((x) => x.id === t.schedule_id);
    if (sch) {
      const due = sch.last_done ? addInterval(sch.last_done, sch.every, sch.unit) : null;
      const day = todayDay();
      sch.log.unshift({ id: mockId("ml"), day, by: actor(), at: nowIso(), notes: `Done through task: ${t.title}`, due, on_time: !due || day <= due, results: t.checklist.map((c) => ({ text: c.text, ok: c.done })), task_id: t.id, registry_status: "skipped", registry_event_id: "" });
      sch.last_done = day;
      if (sch.open_task_id === t.id) sch.open_task_id = "";
      sch.updated_at = nowIso();
    }
  }
  if (t.recurrence && t.due) {
    const due = addInterval(t.due, t.recurrence.every, t.recurrence.unit);
    const start = t.start ? addDays(due, -daysBetween(t.start, t.due)) : null;
    const next = newTask({ ...t, id: "", status: "todo", start, due, checklist: t.checklist.map((c) => ({ ...c, id: mockId("ci"), done: false })), comments: [], time_entries: [], logged_hours: 0, completed_at: null, activity: [] });
    log(next, "recurred", t.id, "");
    s.tasks.push(next);
    t.recurrence = null;
  }
}

function newTask(base: Partial<Task>): Task {
  const id = mockId("t");
  const at = nowIso();
  return {
    description: "", kind: "task", status: "todo", priority: "normal", assignees: [], watchers: [], start: null, due: null, stations: [], sites: [], assets: [], plan_id: "", schedule_id: "", parent_id: "", depends_on: [],
    milestone: false, estimate_hours: 0, logged_hours: 0, time_entries: [], checklist: [], links: [], comments: [], activity: [], recurrence: null, blocked_reason: "", completed_at: null, title: "",
    ...base,
    id, name: resourceName("planner_task", id) ?? "", created_at: at, created_by: actor(), updated_at: at,
  } as Task;
}

export function createTask(s: PlannerState, body: unknown): Task {
  const b = asBody(body);
  const t = newTask({ watchers: [actor()] });
  apply(s, t, b, true);
  t.activity = [{ id: mockId("a"), at: t.created_at, by: actor(), kind: "created", from: "", to: "" }];
  s.tasks.push(t);
  return t;
}

function updateTask(s: PlannerState, id: string, body: unknown): Task {
  const t = findTask(s, id);
  apply(s, t, asBody(body), false);
  t.updated_at = nowIso();
  return t;
}

const matches = (t: Task, q: URLSearchParams) => {
  const has = (k: string) => q.getAll(k).filter(Boolean);
  const inList = (k: string, v: string) => has(k).length === 0 || has(k).includes(v);
  const anyOf = (k: string, vs: string[]) => has(k).length === 0 || vs.some((v) => has(k).includes(v));
  const needle = (q.get("q") ?? "").toLowerCase();
  return (
    inList("status", t.status) && inList("kind", t.kind) && inList("priority", t.priority) && anyOf("assignee", t.assignees) && anyOf("station", t.stations) &&
    (!q.has("plan") || t.plan_id === q.get("plan")) && (!q.has("schedule") || t.schedule_id === q.get("schedule")) && (!q.has("parent") || t.parent_id === q.get("parent")) &&
    (!q.get("due_from") || (!!t.due && t.due >= q.get("due_from")!)) && (!q.get("due_to") || (!!t.due && t.due <= q.get("due_to")!)) &&
    (!needle || `${t.title} ${t.description} ${t.stations.join(" ")}`.toLowerCase().includes(needle))
  );
};

export function registerTasks(api: MockApi) {
  api.get("/tasks", ({ query }) => ({ tasks: plannerStore.get().tasks.filter((t) => matches(t, query)) }));
  api.get("/tasks/{id}", ({ params }) => findTask(plannerStore.get(), params.id!));
  api.post("/tasks", ({ body }) => {
    const s = structuredClone(plannerStore.get());
    const t = createTask(s, body);
    plannerStore.set(s);
    return reply(201, t);
  });
  api.patch("/tasks/{id}", ({ params, body }) => {
    const s = structuredClone(plannerStore.get());
    const t = updateTask(s, params.id!, body);
    plannerStore.set(s);
    return t;
  });
  api.post("/tasks/bulk", ({ body }) => {
    const b = asBody(body);
    const ids = strings(b, "ids") ?? bad("ids is required");
    if (ids.length === 0 || ids.length > 200) bad("ids must name 1 to 200 tasks");
    const patch = asBody(b.patch);
    for (const k of Object.keys(patch)) if (!["status", "priority", "assignees", "due", "kind"].includes(k)) bad(`bulk edit cannot change ${k}`);
    // All or nothing: a refusal for one task changes none.
    const s = structuredClone(plannerStore.get());
    const out = ids.map((id) => updateTask(s, id, patch));
    plannerStore.set(s);
    return { tasks: out };
  });
  api.post("/tasks/{id}/comments", ({ params, body }) => {
    const s = structuredClone(plannerStore.get());
    const t = findTask(s, params.id!);
    const b = asBody(body);
    const text_ = text(b, "body", { required: true, max: 4000 })!;
    const mentions = mentionsIn(text_, s.people);
    t.comments.push({ id: mockId("c"), by: actor(), at: nowIso(), body: text_, mentions });
    log(t, "comment");
    t.watchers = [...new Set([...t.watchers, actor()])];
    notify(s, mentions, { kind: "mention", task_id: t.id, title: t.title });
    notify(s, [...t.watchers, ...t.assignees].filter((w) => !mentions.includes(w)), { kind: "comment", task_id: t.id, title: t.title });
    t.updated_at = nowIso();
    plannerStore.set(s);
    return reply(201, t);
  });
  api.post("/tasks/{id}/time", ({ params, body }) => {
    const s = structuredClone(plannerStore.get());
    const t = findTask(s, params.id!);
    const b = asBody(body);
    const hours = number(b, "hours", 0.25, 24) ?? bad("hours is required");
    const day = dayField(b, "day") ?? todayDay();
    if (day > todayDay()) bad("time cannot be logged for a future day");
    t.time_entries.push({ id: mockId("te"), by: actor(), at: nowIso(), day, hours, note: text(b, "note", { max: 500 }) ?? "" });
    t.logged_hours = t.time_entries.reduce((n, e) => n + e.hours, 0);
    log(t, "time", "", String(hours));
    t.updated_at = nowIso();
    plannerStore.set(s);
    return reply(201, t);
  });
  api.delete("/tasks/{id}", ({ params }) => {
    const s = structuredClone(plannerStore.get());
    const t = findTask(s, params.id!);
    const gone = new Set([t.id, ...s.tasks.filter((x) => x.parent_id === t.id).map((x) => x.id)]);
    s.tasks = s.tasks.filter((x) => !gone.has(x.id)).map((x) => (x.depends_on.some((d) => gone.has(d)) ? { ...x, depends_on: x.depends_on.filter((d) => !gone.has(d)) } : x));
    for (const sch of s.schedules) if (gone.has(sch.open_task_id)) sch.open_task_id = "";
    plannerStore.set(s);
    return reply(204);
  });
}
