import { formatBytes, formatDateTime, formatRelative } from "@kalderaio/i18n";
import { useT } from "@kalderaio/app-sdk";
import { updatesMessages } from "./messages";

export const useUpdatesT = () => useT(updatesMessages);

export const fmt = {
  dateTime: (iso: string) => formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }),
  ago: (iso: string) => formatRelative(iso),
  bytes: (n: number) => formatBytes(n),
};
