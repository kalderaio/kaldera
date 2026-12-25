/**
 * Date ranges for the catalogue pages: a preset ("the last 7 days", ending now) or a custom span of whole days in
 * the volcano's zone ("1 to 28 November", inclusive), kept in the URL (?range=7d, or ?from=2026-11-01&to=2026-11-28)
 * and limited to a page's maximum span.
 */
import { localParts, zoneOffsetMs } from "@openkaldera/wavecharts";

export type Preset = { id: string; days: number; label: string };

export type DateRange =
  | { kind: "preset"; preset: Preset; start: number; end: number }
  | { kind: "custom"; from: string; to: string; start: number; end: number };

const DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Midnight at the start of a calendar date (YYYY-MM-DD) in the zone, as epoch ms; NaN when not a date. */
export function zonedMidnight(date: string, tz: string): number {
  const m = DATE.exec(date);
  if (!m) return NaN;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(utc).toISOString().slice(0, 10) !== date) return NaN; // 2026-02-31
  // The zone's offset at that instant; once more from the corrected guess, for days that change offset.
  let t = utc - zoneOffsetMs(tz, utc);
  t = utc - zoneOffsetMs(tz, t);
  return t;
}

/** The calendar date (YYYY-MM-DD) of an instant in the zone. */
export function zonedDate(t: number, tz: string): string {
  const p = localParts(t, tz);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** Whole days from `from` to `to`, inclusive. */
export function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
}

export type RangeProblem = "invalid" | "order" | "future" | "tooLong";

/** Why a custom span cannot be used, or null: real dates, in order, not after today, at most maxDays. */
export function checkCustom(from: string, to: string, maxDays: number, tz: string, now = Date.now()): RangeProblem | null {
  if (!Number.isFinite(zonedMidnight(from, tz)) || !Number.isFinite(zonedMidnight(to, tz))) return "invalid";
  if (to < from) return "order";
  if (from > zonedDate(now, tz)) return "future";
  if (spanDays(from, to) > maxDays) return "tooLong";
  return null;
}

/**
 * The range the URL names. A preset ends at `now` (rounded up to the minute, so it is stable between renders); a
 * custom span runs from the start of `from` to the end of `to` in the zone. Anything unusable (unknown preset, bad
 * or too long custom dates) falls back to the default preset, so a hand-edited URL never breaks the page.
 */
export function resolveRange(params: URLSearchParams, presets: readonly Preset[], defaultId: string, maxDays: number, tz: string, now: number): DateRange {
  const from = params.get("from");
  const to = params.get("to");
  if (from && to && checkCustom(from, to, maxDays, tz, now) === null) {
    return { kind: "custom", from, to, start: zonedMidnight(from, tz), end: zonedMidnight(nextDay(to), tz) };
  }
  const preset = presets.find((p) => p.id === params.get("range")) ?? presets.find((p) => p.id === defaultId) ?? presets[0]!;
  const end = Math.ceil(now / 60_000) * 60_000;
  return { kind: "preset", preset, start: end - preset.days * DAY, end };
}

export function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
}

/** The URL parameters for a range: a preset's id, or the custom dates (each removes the other). */
export function rangeParams(params: URLSearchParams, r: { preset: string } | { from: string; to: string }): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("range");
  next.delete("from");
  next.delete("to");
  next.delete("page");
  if ("preset" in r) next.set("range", r.preset);
  else {
    next.set("from", r.from);
    next.set("to", r.to);
  }
  return next;
}

/** Hour bins for spans up to three days, day bins beyond. */
export function binFor(r: DateRange): "hour" | "day" {
  return r.end - r.start <= 3 * DAY ? "hour" : "day";
}
