import { formatBytes, formatDateTime, formatRelative } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import { updatesMessages } from "./messages";

export const useUpdatesT = () => useT(updatesMessages);

export const fmt = {
  dateTime: (iso: string) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  ago: (iso: string) => formatRelative(iso),
  bytes: (n: number) => formatBytes(n),
};
