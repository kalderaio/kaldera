/** Calendar days as YYYY-MM-DD: due dates are days, not instants. */
import { wallTime } from "@openkaldera/app-sdk";

export type Day = string;

const pad = (n: number) => String(n).padStart(2, "0");

export function dayOf(d: Date | number): Day {
  const x = typeof d === "number" ? new Date(d) : d;
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** The day it is in the display time zone. */
export const today = (now: number = Date.now()): Day => wallTime(now).slice(0, 10);

/** Local midnight of a day. */
export function parseDay(day: Day): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

export const isDay = (s: unknown): s is Day => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDay(s).getTime());

export function addDays(day: Day, n: number): Day {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return dayOf(d);
}

export function addMonths(day: Day, n: number): Day {
  const d = parseDay(day);
  const target = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(target, last));
  return dayOf(d);
}

/** Whole days from a to b (positive when b is later). */
export function daysBetween(a: Day, b: Day): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

/** Monday of the week the day is in. */
export function weekStart(day: Day): Day {
  const d = parseDay(day);
  const dow = (d.getDay() + 6) % 7;
  return addDays(day, -dow);
}

export function monthStart(day: Day): Day {
  return `${day.slice(0, 7)}-01`;
}

/** The days of a month view: whole weeks from the Monday on or before the 1st to the Sunday on or after the last day. */
export function monthGrid(day: Day): Day[] {
  const first = monthStart(day);
  const start = weekStart(first);
  const last = addDays(addMonths(first, 1), -1);
  const end = addDays(weekStart(last), 6);
  const out: Day[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

export function weekDays(day: Day): Day[] {
  const start = weekStart(day);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export const minDay = (a: Day, b: Day) => (a < b ? a : b);
export const maxDay = (a: Day, b: Day) => (a > b ? a : b);

/** Whether the closed ranges [a1, a2] and [b1, b2] share a day. */
export const overlaps = (a1: Day, a2: Day, b1: Day, b2: Day) => a1 <= b2 && b1 <= a2;

/** Working days (Monday to Friday) in [from, to]. */
export function workingDays(from: Day, to: Day): number {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const dow = parseDay(d).getDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}
