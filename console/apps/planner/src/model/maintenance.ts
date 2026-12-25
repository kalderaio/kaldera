import { addDays, addMonths, daysBetween, monthStart, type Day } from "./dates";
import { DUE_SOON_DAYS, type IntervalUnit, type MaintenanceState } from "./domain";

export function addInterval(day: Day, every: number, unit: IntervalUnit): Day {
  if (unit === "month") return addMonths(day, every);
  return addDays(day, unit === "week" ? every * 7 : every);
}

export function nextDue(lastDone: Day | null, every: number, unit: IntervalUnit): Day | null {
  return lastDone ? addInterval(lastDone, every, unit) : null;
}

export function maintenanceState(next: Day | null, todayDay: Day): MaintenanceState {
  if (!next) return "never";
  if (next < todayDay) return "overdue";
  return daysBetween(todayDay, next) <= DUE_SOON_DAYS ? "due_soon" : "ok";
}

/** Worst first, for sorting and for a station's overall state. */
export const STATE_RANK: Record<MaintenanceState, number> = { overdue: 0, never: 1, due_soon: 2, ok: 3 };

export function worstState(states: MaintenanceState[]): MaintenanceState | null {
  if (states.length === 0) return null;
  return [...states].sort((a, b) => STATE_RANK[a] - STATE_RANK[b])[0]!;
}

type LogLike = { day: string; on_time: boolean };

/** On-time share of completed work per month (YYYY-MM-01), oldest first, over `months` months ending this month. */
export function complianceByMonth(logs: LogLike[], todayDay: Day, months: number): { month: Day; done: number; onTime: number }[] {
  const end = monthStart(todayDay);
  const out = Array.from({ length: months }, (_, i) => ({ month: addMonths(end, i - months + 1), done: 0, onTime: 0 }));
  const index = new Map(out.map((m, i) => [m.month, i]));
  for (const l of logs) {
    const i = index.get(monthStart(l.day));
    if (i === undefined) continue;
    out[i]!.done++;
    if (l.on_time) out[i]!.onTime++;
  }
  return out;
}

export function complianceRate(logs: LogLike[]): number | null {
  if (logs.length === 0) return null;
  return logs.filter((l) => l.on_time).length / logs.length;
}
