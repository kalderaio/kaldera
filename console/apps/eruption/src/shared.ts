import { useCallback } from "react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import type { PartState } from "./api";
import { eruptionMessages, type MsgKey, type T } from "./messages";
import { clock } from "./model";

export const useET = (): T => useT(eruptionMessages);

export type Clock = (iso: string | number) => string;
/** Times in the volcano's zone; a day other than today is named. */
export function useClock(tz: string, now: number): Clock {
  return useCallback((iso) => clock(iso, tz, now, formatDateTime), [tz, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
}

export const volcanoLink = (path: string, volcano: string) => `${path}?${new URLSearchParams({ volcano })}`;

/** The sources that did not answer, each with why; those still loading are not missing yet. */
export function missingParts(t: T, parts: [MsgKey, PartState][]): string {
  return parts
    .filter(([, s]) => s === "down" || s === "forbidden")
    .map(([k, s]) => t(s === "down" ? "partDown" : "partForbidden", { part: t(k) }))
    .join(", ");
}
