import { formatDateTime, formatNumber, formatRelative, useT } from "@openkaldera/app-sdk";
import { plannerMessages } from "../messages";
import { daysBetween, parseDay, type Day } from "../model/dates";

export const usePT = () => useT(plannerMessages);
export type PT = ReturnType<typeof usePT>;

export const fmt = {
  day: (d: Day) => formatDateTime(parseDay(d), { day: "numeric", month: "short" }),
  dayYear: (d: Day) => formatDateTime(parseDay(d), { day: "numeric", month: "short", year: "numeric" }),
  weekday: (d: Day) => formatDateTime(parseDay(d), { weekday: "short" }),
  weekdayLong: (d: Day) => formatDateTime(parseDay(d), { weekday: "long", day: "numeric", month: "long" }),
  month: (d: Day) => formatDateTime(parseDay(d), { month: "long", year: "numeric" }),
  monthShort: (d: Day) => formatDateTime(parseDay(d), { month: "short" }),
  monthYear: (d: Day) => formatDateTime(parseDay(d), { month: "short", year: "numeric" }),
  dateTime: (iso: string) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  ago: (iso: string) => formatRelative(iso),
  hours: (h: number) => formatNumber(h, { maximumFractionDigits: 1 }),
  pct: (x: number) => formatNumber(x, { style: "percent", maximumFractionDigits: 0 }),
  num: (n: number) => formatNumber(n),
};

/** "Due today", "3 days overdue", "Due in 2 days", "Due 14 Dec". */
export function dueText(t: PT, due: Day, todayDay: Day, done = false): string {
  const n = daysBetween(todayDay, due);
  if (done) return t("dueOn", { date: fmt.day(due) });
  if (n === 0) return t("dueToday");
  if (n < 0) return t("dueOverdue", { count: -n });
  if (n <= 7) return t("dueIn", { count: n });
  return t("dueOn", { date: fmt.day(due) });
}
