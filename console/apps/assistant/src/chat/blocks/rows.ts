import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import type { ChartBlock, Column } from "../../contract_gen";

export type Row = Record<string, unknown>;

export const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Seconds since the epoch from an RFC 3339 time (or a number of seconds). */
export const seconds = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms / 1000;
};

/** A time as the console shows it: UTC, to the second. */
export const timeText = (v: unknown): string => {
  const s = seconds(v);
  if (s === null) return typeof v === "string" ? v : "";
  return formatDateTime(s * 1000, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: "UTC", timeZoneName: "short" });
};

export const numberText = (v: number, unit?: string) => formatNumber(v, { maximumFractionDigits: Math.abs(v) >= 100 ? 1 : 3 }) + (unit ? ` ${unit}` : "");

/** A cell as text, by its column's format. */
export function cellText(v: unknown, format?: Column["format"], unit?: string): string {
  if (v === null || v === undefined || v === "") return "";
  if (format === "time") return timeText(v);
  const n = typeof v === "number" ? v : format === "number" ? num(v) : null;
  if (n !== null) return numberText(n, unit);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Rows as tab-separated text with a header line, values as sent (times stay RFC 3339), for pasting into a sheet. */
export function toTsv(columns: Pick<Column, "key" | "label" | "unit">[], rows: Row[]): string {
  const clean = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/[\t\r\n]+/g, " ");
  const head = columns.map((c) => clean(c.unit ? `${c.label} (${c.unit})` : c.label));
  return [head.join("\t"), ...rows.map((r) => columns.map((c) => clean(r[c.key])).join("\t"))].join("\n");
}

/** A chart's rows as table columns: the x values, then each series. */
export function chartColumns(block: ChartBlock, xLabel: string): Column[] {
  const x = block.x ?? "x";
  const xFormat: Column["format"] = block.chart === "bar" ? "text" : block.chart === "scatter" ? "number" : "time";
  return [{ key: x, label: xLabel, format: xFormat }, ...block.series.map((s) => ({ key: s.key, label: s.label, unit: s.unit, format: "number" as const }))];
}

export function extent(rows: Row[], key: string): { min: number; max: number; count: number } | null {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const r of rows) {
    const v = num(r[key]);
    if (v === null) continue;
    count++;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return count ? { min, max, count } : null;
}

// Eight categorical hues in a fixed order, each stepped for its theme; series beyond colour also differ in dash.
const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];

export const isDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
export const seriesColour = (i: number, dark = isDark()) => (dark ? SERIES_DARK : SERIES_LIGHT)[i % 8]!;

export function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
