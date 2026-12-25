import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import type { LogLevel } from "@openkaldera/sdk";
import { logsMessages } from "./messages";
import { timeMs, type Range } from "./model";

export const useLogsT = () => useT(logsMessages);
export type T = ReturnType<typeof useLogsT>;

export const levelLabel = (t: T, l: LogLevel) => t(`level_${l}`);

export const lineTime = (iso: string) =>
  formatDateTime(timeMs(iso), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23" });

/** A row's time: to the millisecond, with the day when the range spans days. */
export const rowTime = (iso: string, withDate: boolean) =>
  formatDateTime(timeMs(iso), {
    ...(withDate ? { month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  });

export const shortTime = (ms: number, withDate: boolean) =>
  formatDateTime(ms, withDate ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "in the last hour", "from … to …": the tail of the verdict and the chart's name. */
export function rangePhrase(t: T, r: Range): string {
  if (r.kind === "preset") return t(`in_${r.preset}`);
  const s = timeMs(r.start);
  const start = shortTime(s, true);
  if (!r.end) return t("inCustomOpen", { start });
  const e = timeMs(r.end);
  return t("inCustom", { start, end: shortTime(e, new Date(s).toDateString() !== new Date(e).toDateString()) });
}

/** A bucket width in its largest whole unit: "1 minute", "5 minutes", "1 hour". */
export function stepText(seconds: number): string {
  const [n, unit] = seconds % 86400 === 0 ? [seconds / 86400, "day"] : seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return formatNumber(n, { style: "unit", unit, unitDisplay: "long" });
}
