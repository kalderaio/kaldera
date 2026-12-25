/** Numbers, energy, periods and rights as the assessment pages show them. */
import { formatNumber } from "@openkaldera/app-sdk";
import type { Assessment } from "../api/schemas";
import { lastDate, zonedDate } from "./period";

/** Energy in joules with an SI prefix: "3.2 MJ". */
export function formatEnergy(j: number | null | undefined): string {
  if (j === null || j === undefined || !Number.isFinite(j)) return "–";
  const a = Math.abs(j);
  const [div, unit] = a >= 1e12 ? [1e12, "TJ"] : a >= 1e9 ? [1e9, "GJ"] : a >= 1e6 ? [1e6, "MJ"] : a >= 1e3 ? [1e3, "kJ"] : [1, "J"];
  return `${formatNumber(j / div, { maximumFractionDigits: j / div >= 100 ? 0 : 2 })} ${unit}`;
}

export function formatKm(v: number | null): string {
  return v === null ? "–" : `${formatNumber(v, { maximumFractionDigits: 1 })} km`;
}

/** A calendar date in the locale: "28 Nov 2026". */
export function formatDate(date: string, locale: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  return new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { ...opts, timeZone: "UTC" }).format(Date.parse(`${date}T00:00:00Z`));
}

/** An assessment's period as dates in its zone: "28 Nov 2026", or "21 – 27 Nov 2026". */
export function periodText(a: Pick<Assessment, "period_start" | "period_end" | "timezone">, locale: string): string {
  const from = zonedDate(Date.parse(a.period_start), a.timezone);
  const to = lastDate(a.period_end, a.timezone);
  if (from === to) return formatDate(from, locale);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${formatDate(from, locale, sameYear ? { day: "numeric", month: "short" } : undefined)} – ${formatDate(to, locale)}`;
}

/** Change from the previous period: +40%, −12%, or "new" from zero. */
export function change(now: number, before: number): { pct: number | null; dir: "up" | "down" | "same" } {
  if (now === before) return { pct: 0, dir: "same" };
  if (before === 0) return { pct: null, dir: "up" };
  const pct = ((now - before) / before) * 100;
  return { pct, dir: pct > 0 ? "up" : "down" };
}

/** IAM permissions on the default catalogue that decide what the user may do with assessments. */
export const ASSESSMENT_PERMISSIONS = ["events.assessments.write", "events.assessments.review", "events.catalogues.update"] as const;

/**
 * What the signed-in user may do with assessments: write drafts, review and publish; the catalogue's owners may
 * also publish their own report.
 */
export function rightsOf(can: (permission: string) => boolean): { write: boolean; review: boolean; admin: boolean } {
  return { write: can("events.assessments.write"), review: can("events.assessments.review"), admin: can("events.catalogues.update") };
}

/** A magnitude with its type: "ML 2.1" (local magnitude when the type is not given). */
export function formatMagnitude(m: number, type: string): string {
  return `${type || "ML"} ${formatNumber(m, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}
