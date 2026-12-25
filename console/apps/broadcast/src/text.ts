import { formatDateTime, formatNumber, formatRelative, useT } from "@openkaldera/app-sdk";
import { broadcastMessages } from "./messages";

export const useBT = () => useT(broadcastMessages);
export type BT = ReturnType<typeof useBT>;

export const fmt = {
  dateTime: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  date: (iso: string | number) => formatDateTime(iso, { dateStyle: "medium" }),
  time: (iso: string | number) => formatDateTime(iso, { timeStyle: "short" }),
  ago: (iso: string | number) => formatRelative(iso),
  num: (n: number) => formatNumber(n),
  pct: (r: number) => formatNumber(r * 100, { maximumFractionDigits: r > 0 && r < 0.1 ? 1 : 0 }),
  money: (n: number, currency = "IDR") => formatNumber(n, { style: "currency", currency, maximumFractionDigits: 0 }),
};
