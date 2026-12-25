import type { Person, Task } from "../api/schemas";
import { addDays, weekStart, type Day } from "./dates";
import { isOverdue } from "./tasks";

export type WeekTrend = { week: Day; created: number; completed: number; open: number };

/** Created and completed per week, and the open count at each week's end, oldest first. */
export function weeklyTrend(tasks: Task[], todayDay: Day, weeks: number): WeekTrend[] {
  const first = addDays(weekStart(todayDay), -7 * (weeks - 1));
  return Array.from({ length: weeks }, (_, i) => {
    const from = addDays(first, i * 7);
    const to = addDays(from, 6);
    const end = to < todayDay ? to : todayDay;
    let created = 0;
    let completed = 0;
    let open = 0;
    for (const t of tasks) {
      const c = t.created_at.slice(0, 10);
      if (c >= from && c <= to) created++;
      if (t.completed_at && t.completed_at >= from && t.completed_at <= to) completed++;
      if (c <= end && (!t.completed_at || t.completed_at > end) && (t.status !== "done" || t.completed_at)) open++;
    }
    return { week: from, created, completed, open };
  });
}

/** Done tasks that had a due date, and the share finished by it. */
export function onTimeRate(tasks: Task[], since: Day): { done: number; onTime: number } {
  const done = tasks.filter((t) => t.status === "done" && t.due && t.completed_at && t.completed_at >= since);
  return { done: done.length, onTime: done.filter((t) => t.completed_at! <= t.due!).length };
}

/** Overdue open tasks per team (a task counts once for each team among its assignees; unassigned is ""). */
export function overdueByTeam(tasks: Task[], people: Person[], todayDay: Day): { team: string; count: number }[] {
  const team = new Map(people.map((p) => [p.email, p.team]));
  const m = new Map<string, number>();
  for (const t of tasks) {
    if (!isOverdue(t, todayDay)) continue;
    const teams = new Set(t.assignees.map((a) => team.get(a) ?? ""));
    if (teams.size === 0) teams.add("");
    for (const k of teams) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].map(([k, count]) => ({ team: k, count })).sort((a, b) => b.count - a.count);
}

/** Hours logged per week, for the effort trend. */
export function hoursByWeek(tasks: Task[], todayDay: Day, weeks: number): { week: Day; hours: number }[] {
  const first = addDays(weekStart(todayDay), -7 * (weeks - 1));
  const out = Array.from({ length: weeks }, (_, i) => ({ week: addDays(first, i * 7), hours: 0 }));
  for (const t of tasks)
    for (const e of t.time_entries) {
      const i = out.findIndex((w) => e.day >= w.week && e.day <= addDays(w.week, 6));
      if (i >= 0) out[i]!.hours += e.hours;
    }
  return out;
}
