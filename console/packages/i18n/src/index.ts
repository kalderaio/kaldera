/**
 * @openkaldera/i18n: every user-visible string in the console goes through here.
 *
 *   const m = defineMessages("network", { en: { title: "Network", sites: "{count, plural, one {# site} other {# sites}}" },
 *                                          id: { title: "Jaringan", sites: "{count, plural, other {# lokasi}}" } });
 *   const t = useT(m);  t("sites", { count: 3 })
 *
 * Messages are ICU MessageFormat (plural, select, number, date). Locales are English (en) and Bahasa Indonesia (id).
 * The current locale is a small external store, so any package can read it without a provider; it is persisted in
 * localStorage and mirrored to <html lang>. Numbers, dates and units are formatted with Intl for the current locale.
 */
import { IntlMessageFormat } from "intl-messageformat";
import { Fragment, createElement, useSyncExternalStore, type ReactNode } from "react";

import { displayZone, useDisplayZone, zoneLabel } from "./zone";

export * from "./zone";

export type Locale = "en" | "id";
export const LOCALES: { code: Locale; label: string }[] = [
  { code: "en", label: "English" },
  { code: "id", label: "Bahasa Indonesia" },
];
export const DEFAULT_LOCALE: Locale = "en";
const STORAGE_KEY = "kal.locale";

// ---- locale store --------------------------------------------------------------------------------

function initialLocale(): Locale {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "id") return saved;
  } catch {
    /* storage unavailable */
  }
  const nav = globalThis.navigator?.language?.toLowerCase() ?? "";
  return nav.startsWith("id") ? "id" : DEFAULT_LOCALE;
}

let current: Locale = initialLocale();
const listeners = new Set<() => void>();

function applyDocumentLang(l: Locale) {
  if (typeof document !== "undefined") document.documentElement.lang = l;
}
applyDocumentLang(current);

export function getLocale(): Locale {
  return current;
}

/** Whether this device's user chose a language (else the platform's default or the browser's applies). */
export function hasChosenLocale(): boolean {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    return saved === "en" || saved === "id";
  } catch {
    return false;
  }
}

/** The platform's default language, for a user who has not chosen one: applied, not remembered. */
export function applyDefaultLocale(l: Locale): void {
  if (hasChosenLocale() || l === current) return;
  current = l;
  applyDocumentLang(l);
  for (const fn of listeners) fn();
}

/** Changes the locale for the whole console and remembers it on this device. */
export function setLocale(l: Locale): void {
  if (l === current) return;
  current = l;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, l);
  } catch {
    /* storage unavailable */
  }
  applyDocumentLang(l);
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The current locale; re-renders when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

// ---- catalogs ------------------------------------------------------------------------------------

export type Catalog<K extends string> = { readonly [key in K]: string };
export type Messages<K extends string> = { readonly ns: string; readonly en: Catalog<K>; readonly id: Catalog<K> };

const registry = new Map<string, Messages<string>>();

/**
 * Registers a namespace in both locales. The Indonesian catalog must have exactly the English keys, checked by the
 * types and again at run time by a unit test.
 */
export function defineMessages<K extends string>(ns: string, catalogs: { en: Catalog<K>; id: Catalog<NoInfer<K>> }): Messages<K> {
  const m: Messages<K> = { ns, en: catalogs.en, id: catalogs.id };
  registry.set(ns, m as Messages<string>);
  return m;
}

/** Every registered namespace, for tests and for exporting catalogs to translators. */
export function allMessages(): Messages<string>[] {
  return [...registry.values()];
}

const cache = new Map<string, IntlMessageFormat>();

export type Values = Record<string, string | number | boolean | Date | null | undefined>;

/** Formats one message outside React. */
export function format<K extends string>(m: Messages<K>, key: K, values?: Values, locale: Locale = current): string {
  const source = m[locale][key] ?? m.en[key];
  if (source === undefined) return `${m.ns}.${key}`;
  const id = `${locale}\u0000${m.ns}\u0000${key}`;
  let f = cache.get(id);
  if (!f) {
    f = new IntlMessageFormat(source, locale === "id" ? "id-ID" : "en-GB");
    cache.set(id, f);
  }
  const out = f.format(values as Record<string, unknown>);
  return Array.isArray(out) ? out.join("") : String(out);
}

/** A translate function for a namespace; re-renders on a change of locale or of the display time zone. */
export function useT<K extends string>(m: Messages<K>): (key: K, values?: Values) => string {
  const locale = useLocale();
  useDisplayZone();
  return (key, values) => format(m, key, values, locale);
}

/**
 * Rich text: a message with tags, for sentences that hold inline elements (code, links, emphasis). The sentence
 * stays whole in the catalog, so translators can move the element:
 *
 *   en: { stationScope: "<code>read:ST01</code> reads one station." }
 *   rich("stationScope", { code: (chunks) => <code>{chunks}</code> })
 *
 * Tag contents are translatable text; identifiers inside them may stay as they are.
 */
export type RichValues = Record<string, string | number | Date | ReactNode | ((chunks: ReactNode[]) => ReactNode)>;

export function formatRich<K extends string>(m: Messages<K>, key: K, values: RichValues, locale: Locale = current): ReactNode {
  const source = m[locale][key] ?? m.en[key];
  if (source === undefined) return `${m.ns}.${key}`;
  const out = new IntlMessageFormat(source, locale === "id" ? "id-ID" : "en-GB").format<ReactNode>(values as Record<string, never>);
  return Array.isArray(out) ? createElement(Fragment, null, ...out.map((part, i) => createElement(Fragment, { key: i }, part))) : out;
}

/** The rich-text counterpart of useT. */
export function useRich<K extends string>(m: Messages<K>): (key: K, values: RichValues) => ReactNode {
  const locale = useLocale();
  useDisplayZone();
  return (key, values) => formatRich(m, key, values, locale);
}

// ---- formatting ----------------------------------------------------------------------------------

/** BCP 47 tag used for Intl. English uses day-month-year, 24-hour time; Indonesian follows id-ID. */
export function intlTag(l: Locale = current): string {
  return l === "id" ? "id-ID" : "en-GB";
}

export function formatNumber(n: number, opts?: Intl.NumberFormatOptions, l: Locale = current): string {
  return new Intl.NumberFormat(intlTag(l), opts).format(n);
}

/** A moment in the display zone (or opts.timeZone). Without options it names the zone; other callers leave that to the page. */
export function formatDateTime(iso: string | number | Date, opts?: Intl.DateTimeFormatOptions, l: Locale = current): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatDay(iso, opts, l);
  const timeZone = opts?.timeZone ?? displayZone();
  if (!opts) return formatInZone(d, { dateStyle: "medium", timeStyle: "medium" }, l);
  return new Intl.DateTimeFormat(intlTag(l), { ...opts, timeZone }).format(d);
}

/** The same with the zone named after it, for a time read apart from its page. */
export function formatInZone(iso: string | number | Date, opts: Intl.DateTimeFormatOptions, l: Locale = current): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : `${formatDateTime(d, opts, l)} ${zoneLabel(opts.timeZone ?? displayZone(), d.getTime())}`;
}

/** A calendar day ("2026-11-28"), the same in every zone. */
export function formatDay(day: string, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium" }, l: Locale = current): string {
  return formatDateTime(`${day.slice(0, 10)}T00:00:00Z`, { ...opts, timeZone: "UTC" }, l);
}

/** "3 minutes ago", "5 menit yang lalu". */
export function formatRelative(iso: string | number | Date, now: number = Date.now(), l: Locale = current): string {
  const t = (iso instanceof Date ? iso : new Date(iso)).getTime();
  if (Number.isNaN(t)) return "—";
  const s = Math.round((t - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(intlTag(l), { numeric: "auto" });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}

/** Byte sizes with Intl units: "1.5 MB". */
export function formatBytes(n: number, l: Locale = current): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
  let v = n;
  let i = 0;
  while (Math.abs(v) >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  // Intl's short form for bytes is the word "byte"; the symbol B reads better in tables in both languages.
  if (i === 0) return `${new Intl.NumberFormat(intlTag(l)).format(v)} B`;
  return new Intl.NumberFormat(intlTag(l), { style: "unit", unit: units[i], unitDisplay: "short", maximumFractionDigits: v < 10 ? 1 : 0 }).format(v);
}

/** Durations in seconds with Intl units: "4.2 s", "3 min". */
export function formatSeconds(s: number, l: Locale = current): string {
  if (Math.abs(s) < 120) return new Intl.NumberFormat(intlTag(l), { style: "unit", unit: "second", unitDisplay: "short", maximumFractionDigits: 1 }).format(s);
  if (Math.abs(s) < 7200) return new Intl.NumberFormat(intlTag(l), { style: "unit", unit: "minute", unitDisplay: "short", maximumFractionDigits: 0 }).format(s / 60);
  return new Intl.NumberFormat(intlTag(l), { style: "unit", unit: "hour", unitDisplay: "short", maximumFractionDigits: 1 }).format(s / 3600);
}
