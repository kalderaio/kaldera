/**
 * Time zones, helicorder rows and time-axis ticks. Times are epoch milliseconds throughout.
 *
 * Helicorder rows are aligned to the row interval in the volcano's time zone, so a 1-hour row starts
 * on the local hour and a 24-hour helicorder of WIB starts at local midnight, even for zones offset by a half or
 * quarter hour (+05:30, +05:45).
 */

const offsetCache = new Map<string, Intl.DateTimeFormat>();

/** Offset of a zone from UTC at instant t, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(timeZone: string, t: number): number {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return 0;
  const fixed = /^([+-])(\d{2}):?(\d{2})$/.exec(timeZone);
  if (fixed) return (fixed[1] === "-" ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3])) * 60_000;
  let f = offsetCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    offsetCache.set(timeZone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(t))) if (part.type !== "literal") p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** Start of the row containing t: the latest instant ≤ t that is a multiple of the interval in local time. */
export function rowStart(t: number, intervalMs: number, timeZone: string): number {
  const off = zoneOffsetMs(timeZone, t);
  return Math.floor((t + off) / intervalMs) * intervalMs - off;
}

export type HelicorderRow = { index: number; start: number; end: number };

/**
 * The rows of a helicorder ending with the row that contains `end` (the newest, at the bottom). Row 0 is the
 * oldest (the top).
 */
export function helicorderRows(end: number, durationMs: number, intervalMs: number, timeZone: string): HelicorderRow[] {
  const count = Math.max(1, Math.ceil(durationMs / intervalMs));
  const last = rowStart(end, intervalMs, timeZone);
  const rows: HelicorderRow[] = [];
  for (let i = 0; i < count; i++) {
    const start = last - (count - 1 - i) * intervalMs;
    rows.push({ index: i, start, end: start + intervalMs });
  }
  return rows;
}

/** Splits [start, end) into the parts that fall in each row (for event spans and the selection window). */
export function splitAcrossRows(start: number, end: number, rows: readonly HelicorderRow[]): { row: number; start: number; end: number }[] {
  const out: { row: number; start: number; end: number }[] = [];
  for (const r of rows) {
    const a = Math.max(start, r.start);
    const b = Math.min(end, r.end);
    if (a < b) out.push({ row: r.index, start: a, end: b });
  }
  return out;
}

// ---- ticks ---------------------------------------------------------------------------------------------

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const STEPS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500,
  S, 2 * S, 5 * S, 10 * S, 15 * S, 30 * S,
  M, 2 * M, 5 * M, 10 * M, 15 * M, 30 * M,
  H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H,
];

/** The tick step for a span drawn over `px` pixels, aiming at one label every `minPx` pixels. */
export function tickStep(spanMs: number, px: number, minPx = 90): number {
  const target = (spanMs / Math.max(1, px)) * minPx;
  return STEPS.find((s) => s >= target) ?? STEPS[STEPS.length - 1]!;
}

/** Tick instants in [t0, t1], aligned to the step in local time. */
export function timeTicks(t0: number, t1: number, step: number, timeZone: string): number[] {
  const off = zoneOffsetMs(timeZone, t0);
  const first = Math.ceil((t0 + off) / step) * step - off;
  const out: number[] = [];
  for (let t = first; t <= t1 && out.length < 500; t += step) out.push(t);
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Wall-clock parts of t in a zone. */
export function localParts(t: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number; ms: number } {
  const lt = new Date(t + zoneOffsetMs(timeZone, t));
  return { y: lt.getUTCFullYear(), mo: lt.getUTCMonth() + 1, d: lt.getUTCDate(), h: lt.getUTCHours(), mi: lt.getUTCMinutes(), s: lt.getUTCSeconds(), ms: lt.getUTCMilliseconds() };
}

/** A tick label for the step: "14:05", "14:05:30", "05.250" (seconds and milliseconds), with the date at midnight. */
export function tickLabel(t: number, step: number, timeZone: string): string {
  const p = localParts(t, timeZone);
  if (step < S) return `${pad(p.s)}.${pad(p.ms, 3)}`;
  if (step < M) return `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`;
  if (p.h === 0 && p.mi === 0 && step >= H) return `${pad(p.d)}/${pad(p.mo)}`;
  return `${pad(p.h)}:${pad(p.mi)}`;
}

/** "2026-11-28 14:05:30.250" in the zone, for crosshair readouts and forms. */
export function formatInstant(t: number, timeZone: string, withMs = true): string {
  const p = localParts(t, timeZone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${withMs ? `.${pad(p.ms, 3)}` : ""}`;
}

/** A short zone label: "WIB" for Asia/Jakarta, else the UTC offset ("UTC+05:30"). */
export function zoneLabel(timeZone: string, t = Date.now()): string {
  const known: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Pontianak": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT", UTC: "UTC" };
  if (known[timeZone]) return known[timeZone]!;
  const off = zoneOffsetMs(timeZone, t) / M;
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `UTC${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
