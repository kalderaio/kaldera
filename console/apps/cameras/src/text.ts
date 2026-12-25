import { formatBytes, formatDateTime, formatNumber, formatSeconds } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import { camerasMessages } from "./messages";

export const useCamerasT = () => useT(camerasMessages);

export const fmt = {
  time: (iso: string | number) => formatDateTime(iso, { timeStyle: "medium" }),
  dateTime: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  day: (iso: string | number) => formatDateTime(iso, { weekday: "short", day: "numeric", month: "short" }),
  hour: (ms: number) => formatDateTime(ms, { hour: "2-digit", minute: "2-digit" }),
  bytes: (n: number) => formatBytes(n),
  count: (n: number) => formatNumber(n),
  every: (s: number) => formatSeconds(s),
  pct: (f: number) => formatNumber(f, { style: "percent", maximumFractionDigits: 0 }),
};
