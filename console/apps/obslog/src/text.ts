import { formatDateTime, formatNumber, formatRelative, useT } from "@openkaldera/app-sdk";
import { obslogMessages } from "./messages";

export const useOT = () => useT(obslogMessages);
export type OT = ReturnType<typeof useOT>;

export const fmt = {
  dateTime: (iso: string | number, timeZone?: string) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short", timeZone }),
  date: (iso: string | number, timeZone?: string) => formatDateTime(iso, { dateStyle: "medium", timeZone }),
  time: (iso: string | number, timeZone?: string) => formatDateTime(iso, { timeStyle: "short", timeZone }),
  ago: (iso: string | number) => formatRelative(iso),
  num: (n: number, digits = 0) => formatNumber(n, { maximumFractionDigits: digits }),
};
