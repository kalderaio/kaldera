// Formatting shared by every console view. Everything follows the current locale: numbers, dates,
// relative times and byte sizes come from Intl, and the words ("never", "just now") from the ui catalog.
import {
  format,
  formatBytes as i18nBytes,
  formatDateTime as i18nDateTime,
  formatNumber as i18nNumber,
  formatRelative as i18nRelative,
  intlTag,
} from "@openkaldera/i18n";

import { uiMessages as m } from "./messages";

/** Go's zero time marks "never". Returns null for it. */
export function parseTime(iso: string): Date | null {
  if (!iso || iso.startsWith("0001-01-01")) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "5 minutes ago" in the current locale; "never" for an empty or zero time. */
export function formatRelative(iso: string, now: number = Date.now()): string {
  const d = parseTime(iso);
  if (!d) return format(m, "never");
  if (Math.abs(now - d.getTime()) < 5000) return format(m, "justNow");
  return i18nRelative(d, now);
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return i18nBytes(0);
  return i18nBytes(n);
}

export function formatNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return i18nNumber(n, opts);
}

/** Clock time in UTC, for chart axes and live views. */
export function formatTime(d: Date): string {
  return new Intl.DateTimeFormat(intlTag(), { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC", hourCycle: "h23" }).format(d);
}

/** Date and time in UTC with the zone shown, so an operator never has to guess the zone of a timestamp. */
export function formatDateTime(iso: string): string {
  const d = parseTime(iso);
  if (!d) return "—";
  return i18nDateTime(d, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC", timeZoneName: "short", hourCycle: "h23" });
}
