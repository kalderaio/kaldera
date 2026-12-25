import { formatDateTime, formatNumber, formatRelative, useT } from "@openkaldera/app-sdk";
import { aviationMessages } from "./messages";

export const useAT = () => useT(aviationMessages);
export type AT = ReturnType<typeof useAT>;

export const fmt = {
  dateTime: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  date: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium" }),
  utc: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }),
  ago: (iso: string | number) => formatRelative(iso),
  num: (n: number) => formatNumber(n),
};
