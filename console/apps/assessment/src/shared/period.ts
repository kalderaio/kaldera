/**
 * Periods in the volcano's zone: a daily report covers one local day, a weekly seven, a special up
 * to 31. Dates are calendar dates (YYYY-MM-DD) in the zone; instants come from the service.
 */
import { localParts, zoneOffsetMs } from "@openkaldera/wavecharts";

const DAY = 86_400_000;
export const SPECIAL_MAX_DAYS = 31;

/** The calendar date (YYYY-MM-DD) of an instant in the zone. */
export function zonedDate(t: number, tz: string): string {
  const p = localParts(t, tz);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** Midnight at the start of a calendar date in the zone (epoch ms); NaN when not a date. */
export function zonedMidnight(date: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return NaN;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(utc).toISOString().slice(0, 10) !== date) return NaN;
  let t = utc - zoneOffsetMs(tz, utc);
  t = utc - zoneOffsetMs(tz, t);
  return t;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`, inclusive. */
export function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
}

/**
 * The default period for a new report, as calendar dates (inclusive):
 * - daily: today until 08:00 local is still "yesterday's report" time, so yesterday then, today after;
 * - weekly: the seven days ending yesterday;
 * - special: today.
 */
export function defaultPeriod(kind: "daily" | "weekly" | "special", tz: string, now = Date.now()): { from: string; to: string } {
  const today = zonedDate(now, tz);
  const hour = localParts(now, tz).h;
  if (kind === "daily") {
    const d = hour < 8 ? addDays(today, -1) : today;
    return { from: d, to: d };
  }
  if (kind === "weekly") return { from: addDays(today, -7), to: addDays(today, -1) };
  return { from: today, to: today };
}

export type PeriodProblem = "invalid" | "order" | "future" | "tooLong" | "weekLength";

/** Why a period cannot be used for a kind, or null. */
export function checkPeriod(kind: "daily" | "weekly" | "special", from: string, to: string, tz: string, now = Date.now()): PeriodProblem | null {
  if (!Number.isFinite(zonedMidnight(from, tz)) || !Number.isFinite(zonedMidnight(to, tz))) return "invalid";
  if (to < from) return "order";
  if (from > zonedDate(now, tz)) return "future";
  const n = spanDays(from, to);
  if (kind === "daily" && n !== 1) return "invalid";
  if (kind === "weekly" && n !== 7) return "weekLength";
  if (kind === "special" && n > SPECIAL_MAX_DAYS) return "tooLong";
  return null;
}

/** The last calendar date of a period [start, end) given as instants: end minus a moment. */
export function lastDate(endIso: string, tz: string): string {
  return zonedDate(Date.parse(endIso) - 1, tz);
}
