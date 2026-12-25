import type { Person, Task } from "../api/schemas";
import { addDays, maxDay, minDay, overlaps, parseDay, weekStart, workingDays, type Day } from "./dates";

export type WeekLoad = { week: Day; hours: number; capacity: number; tasks: number; away: number };

const isWorkday = (d: Day) => {
  const dow = parseDay(d).getDay();
  return dow !== 0 && dow !== 6;
};

/** Working days of the absence that fall in [from, to]. */
function awayDays(p: Person, from: Day, to: Day): number {
  let n = 0;
  for (const a of p.absences) {
    if (a.kind === "field" || !overlaps(a.from, a.to, from, to)) continue;
    n += workingDays(maxDay(a.from, from), minDay(a.to, to));
  }
  return Math.min(n, workingDays(from, to));
}

/**
 * Planned hours per person per week: each open task's remaining estimate, shared between its assignees and spread
 * over the working days from its start (or today) to its due date. Work already late counts in the current week.
 * Capacity is the person's weekly hours less leave, training and sick days; field duty is work, not absence.
 */
export function workload(people: Person[], tasks: Task[], todayDay: Day, weeks: number): Map<string, WeekLoad[]> {
  const first = weekStart(todayDay);
  const starts = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));
  const out = new Map<string, WeekLoad[]>();
  for (const p of people) {
    out.set(
      p.email,
      starts.map((w) => {
        const away = awayDays(p, w, addDays(w, 6));
        return { week: w, hours: 0, capacity: (p.capacity_hours * (5 - away)) / 5, tasks: 0, away };
      }),
    );
  }
  for (const t of tasks) {
    if (t.status === "done" || !t.due || t.assignees.length === 0) continue;
    const remaining = Math.max(0, t.estimate_hours - t.logged_hours);
    if (remaining === 0) continue;
    const from = maxDay(t.start ?? t.due, todayDay);
    const to = maxDay(t.due, todayDay);
    const days: Day[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(d)) days.push(d);
    if (days.length === 0) days.push(to);
    const per = remaining / days.length / t.assignees.length;
    for (const a of t.assignees) {
      const rows = out.get(a);
      if (!rows) continue;
      const touched = new Set<number>();
      for (const d of days) {
        const i = Math.floor((parseDay(weekStart(d)).getTime() - parseDay(first).getTime()) / (7 * 86_400_000));
        if (i < 0 || i >= weeks) continue;
        rows[i]!.hours += per;
        touched.add(i);
      }
      for (const i of touched) rows[i]!.tasks++;
    }
  }
  return out;
}

export const loadRatio = (w: WeekLoad) => (w.capacity > 0 ? w.hours / w.capacity : w.hours > 0 ? Infinity : 0);
export const loadLevel = (w: WeekLoad): "free" | "ok" | "full" | "over" => {
  const r = loadRatio(w);
  return r > 1 ? "over" : r >= 0.8 ? "full" : r > 0 ? "ok" : "free";
};

/** The person's absence covering the day, if any. */
export const absenceOn = (p: Person, day: Day) => p.absences.find((a) => a.from <= day && day <= a.to) ?? null;
