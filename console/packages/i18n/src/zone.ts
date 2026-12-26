/**
 * The time zone the whole console shows times in: a store like the locale's, persisted in localStorage. The choice is
 * the volcano's zone, UTC or the browser's; the frame says which volcano and office zone apply to the open page.
 */
import { useMemo, useState, useSyncExternalStore } from "react";

export type ZoneChoice = "volcano" | "utc" | "browser";
export const ZONE_CHOICES: ZoneChoice[] = ["volcano", "utc", "browser"];
const STORAGE_KEY = "kal.timezone";

const isChoice = (v: unknown): v is ZoneChoice => ZONE_CHOICES.includes(v as ZoneChoice);

/** The computer's own zone. */
export function browserZone(): string {
  return validZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";
}

const known = new Map<string, boolean>();
/** The zone's name when this browser knows it, else null. */
export function validZone(zone: string | null | undefined): string | null {
  if (!zone) return null;
  let ok = known.get(zone);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: zone });
      ok = true;
    } catch {
      ok = false;
    }
    known.set(zone, ok);
  }
  return ok ? zone : null;
}

function initialChoice(): ZoneChoice {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isChoice(saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  return "volcano";
}

let choice: ZoneChoice = initialChoice();
let volcano: string | null = null;
let office = "UTC";
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

export function subscribeZone(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const getZoneChoice = (): ZoneChoice => choice;

/** Changes the zone for the whole console and remembers it on this device. */
export function setZoneChoice(c: ZoneChoice): void {
  if (c === choice) return;
  choice = c;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, c);
  } catch {
    /* storage unavailable */
  }
  emit();
}

/** The open page's volcano zone (null on a page that is not about one), and the office's for those pages. */
export function setZoneContext(ctx: { volcano?: string | null; office?: string }): void {
  const v = ctx.volcano === undefined ? volcano : validZone(ctx.volcano);
  const o = ctx.office === undefined ? office : (validZone(ctx.office) ?? "UTC");
  if (v === volcano && o === office) return;
  volcano = v;
  office = o;
  emit();
}

/** The zone a choice stands for on the open page, or for a record of the volcano whose zone is `own`. */
export function zoneOf(c: ZoneChoice, own?: string | null): string {
  if (c === "utc") return "UTC";
  if (c === "browser") return browserZone();
  return validZone(own) ?? volcano ?? office;
}

export const displayZone = (own?: string | null): string => zoneOf(choice, own);

/**
 * The zone to show times in; re-renders when it changes. A record of one volcano passes that volcano's zone, which is
 * used when the person chose volcano time.
 */
export function useDisplayZone(own?: string | null): string {
  const get = () => displayZone(own);
  return useSyncExternalStore(subscribeZone, get, get);
}

export function useZoneChoice(): ZoneChoice {
  return useSyncExternalStore(subscribeZone, getZoneChoice, getZoneChoice);
}

// ---- clocks --------------------------------------------------------------------------------------

const MINUTE = 60_000;
const DAY = 86_400_000;
const clocks = new Map<string, Intl.DateTimeFormat>();

/** How far the zone's clock is ahead of UTC at a moment, in milliseconds. */
export function zoneOffset(zone: string, ms: number): number {
  if (zone === "UTC" || !Number.isFinite(ms)) return 0;
  let f = clocks.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    clocks.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(ms)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** A short name for the zone: "WIB", "UTC", else its offset at that moment ("UTC+05:30"). */
export function zoneLabel(zone: string, ms: number = Date.now()): string {
  const names: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Pontianak": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" };
  if (names[zone]) return names[zone];
  const min = Math.round(zoneOffset(zone, ms) / MINUTE);
  if (min === 0) return "UTC";
  const two = (n: number) => String(n).padStart(2, "0");
  return `UTC${min < 0 ? "-" : "+"}${two(Math.floor(Math.abs(min) / 60))}:${two(Math.abs(min) % 60)}`;
}

/** The zone's name for a page or a form, whose times can be of any season: its own name when its offset changes. */
export function zoneName(zone: string): string {
  const year = new Date().getUTCFullYear();
  return zoneOffset(zone, Date.UTC(year, 0, 1)) === zoneOffset(zone, Date.UTC(year, 6, 1)) ? zoneLabel(zone) : zone;
}

/** The wall clock at a moment, as "2026-11-28T14:05:30.250": sliced to 16 it is a datetime-local value, to 10 a day. */
export function wallTime(ms: number, zone: string = displayZone()): string {
  return Number.isFinite(ms) ? new Date(ms + zoneOffset(zone, ms)).toISOString().slice(0, 23) : "";
}

/**
 * The moment a wall clock in the zone shows `wall` ("2026-11-28T14:05", or a day for its midnight); NaN when it is
 * not a time. An hour the clock repeats is its first pass; one it skips counts from before the change.
 */
export function wallInstant(wall: string, zone: string = displayZone()): number {
  const asUtc = Date.parse(`${wall.length === 10 ? `${wall}T00:00` : wall}Z`);
  return Number.isNaN(asUtc) ? NaN : fromWall(asUtc, zone);
}

function fromWall(asUtc: number, zone: string): number {
  const before = asUtc - zoneOffset(zone, asUtc - DAY);
  const after = asUtc - zoneOffset(zone, asUtc + DAY);
  const shows = (t: number) => t + zoneOffset(zone, t) === asUtc;
  return shows(before) || !shows(after) ? before : after;
}

/** The moments from t0 to t1 at which the zone's clock shows a whole step (in milliseconds): midnights for a day. */
export function zoneTicks(t0: number, t1: number, step: number, zone: string = displayZone()): number[] {
  const out: number[] = [];
  if (!(step > 0) || !(t1 >= t0)) return out;
  for (let wall = Math.ceil((t0 + zoneOffset(zone, t0)) / step) * step; out.length < 5000; wall += step) {
    const t = fromWall(wall, zone);
    if (t > t1) break;
    if (t >= t0 && t !== out[out.length - 1]) out.push(t);
  }
  return out;
}

/** The midnight `days` after the one that starts the moment's day in the zone. */
export function dayStart(ms: number, days = 0, zone: string = displayZone()): number {
  const day = Date.parse(`${wallTime(ms, zone).slice(0, 10)}T00:00:00Z`) + days * DAY;
  return wallInstant(new Date(day).toISOString().slice(0, 10), zone);
}

/** The last second of a day ("2026-11-28") in the zone, as an instant; null when it is not a day. */
export function dayEnd(day: string, zone: string = displayZone()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return null;
  return new Date(dayStart(wallInstant(day, zone), 1, zone) - 1000).toISOString();
}

export type InputZone = {
  zone: string;
  name: string;
  /** A moment as a datetime-local value; "" when there is none. */
  show: (at: string | number | null | undefined) => string;
  /** The moment of a datetime-local value, in milliseconds; NaN when it is not a time. */
  read: (value: string) => number;
  /** The same as RFC 3339 in UTC; "" when it is not a time. */
  iso: (value: string) => string;
  /** A field's label with the zone: "Start (WIB)". */
  label: (text: string) => string;
};

export function inputZone(zone: string): InputZone {
  const name = zoneName(zone);
  const read = (value: string) => wallInstant(value, zone);
  return {
    zone,
    name,
    show: (at) => (at === null || at === undefined || at === "" ? "" : wallTime(typeof at === "number" ? at : Date.parse(at), zone).slice(0, 16)),
    read,
    iso: (value) => (Number.isNaN(read(value)) ? "" : new Date(read(value)).toISOString()),
    label: (text) => `${text} (${name})`,
  };
}

/** The zone a form's times are typed in. It stays as it was when the form opened: a later change would shift what was typed. */
export function useInputZone(own?: string | null): InputZone {
  const [zone] = useState(() => displayZone(own));
  return useMemo(() => inputZone(zone), [zone]);
}
