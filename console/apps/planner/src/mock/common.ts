import { MockError, mockId } from "@openkaldera/sdk";
import type { Plan, Schedule, Task } from "../api/schemas";
import { isDay, today } from "../model/dates";
import { maintenanceState, nextDue } from "../model/maintenance";
import { mockActor } from "./actor";
import type { PlannerState, StoredPlan, StoredSchedule } from "./state";

export const nowIso = () => new Date().toISOString();
export const todayDay = () => today();
export const actor = () => mockActor();

export const bad = (msg: string): never => {
  throw new MockError(400, msg);
};
export const notFound = (what: string): never => {
  throw new MockError(404, `${what} not found`);
};
export const conflict = (msg: string): never => {
  throw new MockError(409, msg);
};
export const forbidden = (msg: string): never => {
  throw new MockError(403, msg);
};

export type Body = Record<string, unknown>;
export const asBody = (b: unknown): Body => (b && typeof b === "object" && !Array.isArray(b) ? (b as Body) : bad("the body must be a JSON object"));

export function text(b: Body, key: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = b[key];
  if (v === undefined) return opts.required ? bad(`${key} is required`) : undefined;
  if (typeof v !== "string") return bad(`${key} must be a string`);
  const s = v.trim();
  if (opts.required && !s) bad(`${key} is required`);
  if (opts.max && s.length > opts.max) bad(`${key} is longer than ${opts.max} characters`);
  return s;
}

export function oneOf<T extends string>(b: Body, key: string, values: readonly T[]): T | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !values.includes(v as T)) bad(`${key} must be one of ${values.join(", ")}`);
  return v as T;
}

export function dayField(b: Body, key: string): string | null | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (!isDay(v)) bad(`${key} must be a date (YYYY-MM-DD)`);
  return v as string;
}

export function strings(b: Body, key: string): string[] | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x.trim())) bad(`${key} must be a list of non-empty strings`);
  return [...new Set((v as string[]).map((x) => x.trim()))];
}

export function number(b: Body, key: string, min: number, max: number): number | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) bad(`${key} must be a number from ${min} to ${max}`);
  return v as number;
}

export function checkPeople(s: PlannerState, emails: string[], key: string) {
  const known = new Set(s.people.map((p) => p.email));
  const unknown = emails.filter((e) => !known.has(e) && e !== actor());
  if (unknown.length) bad(`${key}: ${unknown.join(", ")} is not in the people directory`);
}

export function notify(s: PlannerState, to: string[], n: { kind: string; task_id?: string; plan_id?: string; title: string }) {
  const by = actor();
  for (const email of new Set(to)) {
    if (email === by) continue;
    s.notifications.unshift({ id: mockId("n"), at: nowIso(), by, task_id: n.task_id ?? "", plan_id: n.plan_id ?? "", doc_id: "", kind: n.kind, title: n.title, read: false, to: email });
  }
  s.notifications = s.notifications.slice(0, 500);
}

export function planOut(s: PlannerState, p: StoredPlan): Plan {
  const tasks = s.tasks.filter((t) => t.plan_id === p.id && !t.parent_id);
  const t0 = todayDay();
  return {
    ...p,
    progress: {
      tasks: tasks.length,
      done: tasks.filter((t) => t.status === "done").length,
      overdue: tasks.filter((t) => t.status !== "done" && t.due && t.due < t0).length,
      estimate_hours: tasks.reduce((n, t) => n + t.estimate_hours, 0),
      logged_hours: tasks.reduce((n, t) => n + t.logged_hours, 0),
    },
  };
}

export function scheduleOut(s: StoredSchedule): Schedule {
  const next = nextDue(s.last_done, s.every, s.unit);
  return { ...s, next_due: next, state: maintenanceState(next, todayDay()) };
}

export const findTask = (s: PlannerState, id: string): Task => s.tasks.find((t) => t.id === id) ?? notFound("task");
export const findPlan = (s: PlannerState, id: string): StoredPlan => s.plans.find((p) => p.id === id) ?? notFound("plan");
export const findSchedule = (s: PlannerState, id: string): StoredSchedule => s.schedules.find((x) => x.id === id) ?? notFound("schedule");
