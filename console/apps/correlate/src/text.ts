import { formatDateTime, useT } from "@openkaldera/app-sdk";
import type { Grid } from "./model/grid";
import { correlateMessages } from "./messages";

export const useCT = () => useT(correlateMessages);
export type CT = ReturnType<typeof useCT>;

/** A bin in words: its day, or its hour; a week by its first day. */
export function binText(t: CT, g: Grid, i: number, short = false): string {
  const at = g.edges[i]! * 1000;
  if (g.step === "hour") return formatDateTime(at, { dateStyle: "medium", timeStyle: "short", timeZone: g.zone });
  const day = formatDateTime(at, short ? { day: "numeric", month: "short", timeZone: g.zone } : { dateStyle: "medium", timeZone: g.zone });
  return g.step === "week" && !short ? t("weekOf", { day }) : day;
}

export const dayText = (seconds: number, zone: string): string => formatDateTime(seconds * 1000, { dateStyle: "medium", timeZone: zone });
