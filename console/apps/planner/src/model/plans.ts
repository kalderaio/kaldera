import type { Plan, Risk, Task } from "../api/schemas";
import { addDays, daysBetween, maxDay, minDay, type Day } from "./dates";
import type { PlanStatus } from "./domain";

/** The days a task occupies on a timeline: start to due, or the due day alone. */
export function taskSpan(t: Pick<Task, "start" | "due">): { from: Day; to: Day } | null {
  if (!t.due && !t.start) return null;
  const to = t.due ?? t.start!;
  return { from: t.start && t.start <= to ? t.start : to, to };
}

/**
 * The critical path: the chain of dependent tasks with the longest total span, the one that sets the finish. Returns
 * the ids on it. Tasks without dates take no time.
 */
export function criticalPath(tasks: Task[]): Set<string> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map<string, { len: number; prev: string | null }>();
  const dur = (t: Task) => {
    const s = taskSpan(t);
    return s ? daysBetween(s.from, s.to) + 1 : 0;
  };
  const visit = (id: string, stack: Set<string>): { len: number; prev: string | null } => {
    const hit = memo.get(id);
    if (hit) return hit;
    const t = byId.get(id);
    if (!t || stack.has(id)) return { len: 0, prev: null };
    stack.add(id);
    let best = { len: 0, prev: null as string | null };
    for (const d of t.depends_on) {
      if (!byId.has(d)) continue;
      const r = visit(d, stack);
      if (r.len > best.len) best = { len: r.len, prev: d };
    }
    stack.delete(id);
    const out = { len: best.len + dur(t), prev: best.prev };
    memo.set(id, out);
    return out;
  };
  let end: string | null = null;
  let max = 0;
  for (const t of tasks) {
    const r = visit(t.id, new Set());
    if (r.len > max || (r.len === max && end && (t.due ?? "") > (byId.get(end)!.due ?? ""))) {
      max = r.len;
      end = t.id;
    }
  }
  const path = new Set<string>();
  for (let cur = end; cur; cur = memo.get(cur)?.prev ?? null) path.add(cur);
  return path.size > 1 ? path : new Set();
}

/** The days a set of spans covers, padded, for a timeline's axis. */
export function timelineRange(spans: { from: Day; to: Day }[], todayDay: Day, pad = 2): { from: Day; to: Day } {
  if (spans.length === 0) return { from: addDays(todayDay, -7), to: addDays(todayDay, 21) };
  let from = spans[0]!.from;
  let to = spans[0]!.to;
  for (const s of spans) {
    from = minDay(from, s.from);
    to = maxDay(to, s.to);
  }
  return { from: addDays(from, -pad), to: addDays(to, pad) };
}

/** Plan progress as a share of its top-level tasks done. */
export const planCompletion = (p: Pick<Plan, "progress">) => (p.progress.tasks ? p.progress.done / p.progress.tasks : 0);

/** Days the plan's end has moved from its approved baseline (positive is late). */
export const slipDays = (p: Pick<Plan, "end" | "baseline_end">) => (p.baseline_end ? daysBetween(p.baseline_end, p.end) : 0);

/** Where a plan stands on its schedule: ahead or on track, at risk (behind the time elapsed), or late. */
export function planHealth(p: Plan, todayDay: Day): "on_track" | "at_risk" | "late" | "none" {
  if (p.status !== "in_progress" && p.status !== "approved") return "none";
  if (p.end < todayDay) return "late";
  if (p.progress.overdue > 0) return "at_risk";
  const total = daysBetween(p.start, p.end) + 1;
  const elapsed = Math.min(total, Math.max(0, daysBetween(p.start, todayDay) + 1));
  if (p.status === "in_progress" && p.progress.tasks && planCompletion(p) + 0.25 < elapsed / total) return "at_risk";
  return "on_track";
}

export const riskScore = (r: Pick<Risk, "likelihood" | "impact">) => r.likelihood * r.impact;
export const riskLevel = (score: number): "low" | "medium" | "high" | "critical" => (score >= 15 ? "critical" : score >= 10 ? "high" : score >= 5 ? "medium" : "low");

export const PLAN_STATUS_STEPS: PlanStatus[] = ["draft", "proposed", "approved", "in_progress", "done"];

/** Submitted plans someone else must decide on: one's own cannot be approved. */
export const awaitingReview = (plans: Plan[], me: string) => plans.filter((p) => p.status === "proposed" && [...p.reviews].reverse().find((r) => r.action === "submit")?.by !== me);
