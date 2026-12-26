import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";

export const STATION_COLORS = ["var(--dfm-s1)", "var(--dfm-s2)", "var(--dfm-s3)", "var(--dfm-s4)"];
/** Stations on one chart at once: four categorical hues stay distinguishable for every reader. */
export const MAX_COMPARE = STATION_COLORS.length;
export const UP = "var(--dfm-up)";
export const DOWN = "var(--dfm-down)";

export const signed = (v: number, digits = 1) => formatNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: "exceptZero" });
export const plain = (v: number, digits = 1) => formatNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const pm = (v: number, s: number, digits = 1) => `${signed(v, digits)} ± ${plain(s, digits)}`;
/** A UTC day, which positions are solved for. */
export const day = (t: string | number) => formatDateTime(t, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const dayTime = (t: string | number) => formatDateTime(t, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const isoDay = (t: string | number) => new Date(t).toISOString().slice(0, 10);
export const volume = (m3: number) => formatNumber(m3 / 1e6, { maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: "exceptZero" });
export const ms = (t: string) => Date.parse(t);
