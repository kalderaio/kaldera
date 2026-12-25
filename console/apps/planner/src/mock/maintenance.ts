import { mockId, reply, resourceName, type MockApi } from "@openkaldera/sdk";
import { INTERVAL_UNITS } from "../model/domain";
import { addInterval } from "../model/maintenance";
import { actor, asBody, bad, checkPeople, conflict, dayField, findSchedule, nowIso, number, oneOf, scheduleOut, strings, text, todayDay, type Body } from "./common";
import { plannerStore, type PlannerState, type StoredSchedule } from "./state";
import { createTask } from "./tasks";

const FIELDS = ["station", "title", "description", "every", "unit", "checklist", "default_assignee", "estimate_hours", "last_done"];

function apply(s: PlannerState, x: StoredSchedule, b: Body, isNew: boolean) {
  for (const k of Object.keys(b)) if (!FIELDS.includes(k)) bad(`unknown field ${k}`);
  const station = text(b, "station", { required: isNew, max: 50 });
  if (station !== undefined) x.station = station || bad("station is required");
  const title = text(b, "title", { required: isNew, max: 200 });
  if (title !== undefined) x.title = title || bad("title is required");
  const description = text(b, "description", { max: 4000 });
  if (description !== undefined) x.description = description;
  const every = number(b, "every", 1, 365);
  if (every !== undefined) x.every = Math.round(every);
  else if (isNew) bad("every is required");
  const unit = oneOf(b, "unit", INTERVAL_UNITS);
  if (unit) x.unit = unit;
  const checklist = strings(b, "checklist");
  if (checklist) x.checklist = checklist.slice(0, 50);
  if (b.default_assignee !== undefined) {
    const a = text(b, "default_assignee") ?? "";
    if (a) checkPeople(s, [a], "default_assignee");
    x.default_assignee = a;
  }
  const est = number(b, "estimate_hours", 0, 1000);
  if (est !== undefined) x.estimate_hours = est;
  const last = dayField(b, "last_done");
  if (last !== undefined) {
    if (last && last > todayDay()) bad("last_done cannot be in the future");
    x.last_done = last;
  }
  if (s.schedules.some((o) => o.id !== x.id && o.station === x.station && o.title.toLowerCase() === x.title.toLowerCase())) conflict("this station already has a schedule with that title");
}

export function registerMaintenance(api: MockApi) {
  const s0 = () => plannerStore.get();
  api.get("/maintenance", ({ query }) => {
    const station = query.getAll("station");
    return { schedules: s0().schedules.filter((x) => station.length === 0 || station.includes(x.station)).map(scheduleOut) };
  });
  api.get("/maintenance/{id}", ({ params }) => scheduleOut(findSchedule(s0(), params.id!)));
  api.post("/maintenance", ({ body }) => {
    const s = structuredClone(s0());
    const id = mockId("ms");
    const at = nowIso();
    const x: StoredSchedule = { id, name: resourceName("maintenance_schedule", id) ?? "", station: "", site_id: "", asset_id: "", title: "", description: "", every: 1, unit: "month", checklist: [], default_assignee: "", estimate_hours: 0, auto_open_days: 0, work_type: "inspection", last_done: null, open_task_id: "", log: [], created_at: at, updated_at: at };
    apply(s, x, asBody(body), true);
    s.schedules.push(x);
    plannerStore.set(s);
    return reply(201, scheduleOut(x));
  });
  api.patch("/maintenance/{id}", ({ params, body }) => {
    const s = structuredClone(s0());
    const x = findSchedule(s, params.id!);
    apply(s, x, asBody(body), false);
    x.updated_at = nowIso();
    plannerStore.set(s);
    return scheduleOut(x);
  });
  api.delete("/maintenance/{id}", ({ params }) => {
    const s = structuredClone(s0());
    findSchedule(s, params.id!);
    s.schedules = s.schedules.filter((x) => x.id !== params.id);
    s.tasks = s.tasks.map((t) => (t.schedule_id === params.id ? { ...t, schedule_id: "" } : t));
    plannerStore.set(s);
    return reply(204);
  });
  api.post("/maintenance/{id}/done", ({ params, body }) => {
    const s = structuredClone(s0());
    const x = findSchedule(s, params.id!);
    const b = asBody(body ?? {});
    const day = dayField(b, "day") ?? todayDay();
    if (day > todayDay()) bad("a visit cannot be recorded in the future");
    if (x.last_done && day < x.last_done) bad("a later visit is already recorded");
    let results: { text: string; ok: boolean }[] = [];
    if (b.results !== undefined) {
      if (!Array.isArray(b.results)) bad("results must be a list");
      results = (b.results as unknown[]).map((r) => {
        const o = asBody(r);
        return { text: text(o, "text", { required: true, max: 300 })!, ok: o.ok === true };
      });
    }
    const due = x.last_done ? addInterval(x.last_done, x.every, x.unit) : null;
    let taskId = "";
    if (x.open_task_id) {
      const t = s.tasks.find((tt) => tt.id === x.open_task_id);
      if (t && t.status !== "done") {
        t.status = "done";
        t.completed_at = day;
        t.blocked_reason = "";
        t.activity.push({ id: mockId("a"), at: nowIso(), by: actor(), kind: "status", from: "todo", to: "done" });
        t.updated_at = nowIso();
      }
      taskId = x.open_task_id;
      x.open_task_id = "";
    }
    x.log.unshift({ id: mockId("ml"), day, by: actor(), at: nowIso(), notes: text(b, "notes", { max: 4000 }) ?? "", due, on_time: !due || day <= due, results, task_id: taskId, registry_status: "skipped", registry_event_id: "" });
    x.last_done = day;
    x.updated_at = nowIso();
    plannerStore.set(s);
    return scheduleOut(x);
  });
  api.post("/maintenance/{id}/task", ({ params }) => {
    const s = structuredClone(s0());
    const x = findSchedule(s, params.id!);
    const open = x.open_task_id && s.tasks.find((t) => t.id === x.open_task_id && t.status !== "done");
    if (open) conflict("this schedule already has an open task");
    const out = scheduleOut(x);
    const t = createTask(s, {
      title: `${x.title} (${x.station})`, kind: "maintenance", schedule_id: x.id, stations: [x.station], due: out.next_due && out.next_due > todayDay() ? out.next_due : todayDay(),
      assignees: x.default_assignee ? [x.default_assignee] : [], estimate_hours: x.estimate_hours, checklist: x.checklist.map((c) => ({ text: c, done: false })), priority: out.state === "overdue" ? "high" : "normal",
    });
    x.open_task_id = t.id;
    plannerStore.set(s);
    return reply(201, t);
  });
}
