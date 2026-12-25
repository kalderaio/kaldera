import { LOG_LEVELS, type LogLevel, type LogLine, type LogVolume } from "@openkaldera/sdk";
import { MAX_RANGE_MS, normaliseLevels, resolveRange, timeMs, type Range, type View } from "./model";

export const lineId = (l: Pick<LogLine, "time" | "service" | "station">) => `${l.time}|${l.service}|${l.station ?? ""}`;

const lineKey = (l: LogLine) => `${lineId(l)}|${l.message}`;

export type FacetKind = "service" | "station";
export type FacetState = "in" | "out" | null;
export type FacetRow = { key: string; count: number | null; state: FacetState };

const facetLists = (kind: FacetKind) => (kind === "service" ? (["services", "notServices"] as const) : (["stations", "notStations"] as const));

export function facetState(v: View, kind: FacetKind, key: string): FacetState {
  const [inc, exc] = facetLists(kind);
  return v[inc].includes(key) ? "in" : v[exc].includes(key) ? "out" : null;
}

/** A click adds or removes the name from those shown; with `exclude` (ctrl or cmd), from those left out. */
export function toggleFacet(v: View, kind: FacetKind, key: string, exclude: boolean): Partial<View> {
  const [inc, exc] = facetLists(kind);
  const was = facetState(v, kind, key);
  const without = (xs: string[]) => xs.filter((x) => x !== key);
  if (exclude) return { [inc]: without(v[inc]), [exc]: was === "out" ? without(v[exc]) : [...v[exc], key].sort() };
  return { [inc]: was === "in" ? without(v[inc]) : [...v[inc], key].sort(), [exc]: without(v[exc]) };
}

export function levelState(levels: LogLevel[], l: LogLevel): FacetState {
  return levels.includes(l) ? "in" : null;
}

/** The level facet: a click shows only the levels picked so far plus this one (or takes it back off). */
export function includeLevel(levels: LogLevel[], l: LogLevel): LogLevel[] {
  if (levels.includes(l)) return levels.filter((x) => x !== l);
  return normaliseLevels([...levels, l]);
}

/** With ctrl or cmd: leaves the level out (or brings it back); at least one level stays. */
export function excludeLevel(levels: LogLevel[], l: LogLevel): LogLevel[] {
  const on = levels.length ? levels : [...LOG_LEVELS];
  const next = on.includes(l) ? on.filter((x) => x !== l) : [...on, l];
  return next.length === 0 ? levels : normaliseLevels(next);
}

export function seriesTotals(v: Pick<LogVolume, "series"> | undefined): Map<string, number> | null {
  if (!v) return null;
  return new Map(v.series.map((s) => [s.key, s.counts.reduce((a, b) => a + b, 0)]));
}

/** Rows for a facet: every name known or picked, counted where the volume says, most lines first. */
export function facetRows(totals: Map<string, number> | null, known: string[], v: View, kind: FacetKind): FacetRow[] {
  const [inc, exc] = facetLists(kind);
  const keys = new Set([...known, ...(totals?.keys() ?? []), ...v[inc], ...v[exc]]);
  const rows = [...keys].map((key) => ({ key, count: totals ? (totals.get(key) ?? 0) : null, state: facetState(v, kind, key) }));
  return rows.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.key.localeCompare(b.key));
}

/** Twice the span around its middle, at most 7 days, ending no later than now (then it stays live). */
export function zoomOut(r: Range, now: number): Range {
  const { start, end } = resolveRange(r, now);
  const span = Math.min(MAX_RANGE_MS, (end - start) * 2);
  const mid = (start + end) / 2;
  const e = Math.min(now, mid + span / 2);
  const s = e - span;
  return { kind: "custom", start: new Date(s).toISOString(), end: e >= now ? null : new Date(e).toISOString() };
}

export type Tail = { live: LogLine[]; pending: LogLine[]; paused: boolean };
export const TAIL_START: Tail = { live: [], pending: [], paused: false };
export const MAX_TAIL = 5000;

/** The newer lines (newest first) not already among `known` (newest first), compared near the boundary only. */
export function newerOnly(known: LogLine[], newer: LogLine[]): LogLine[] {
  if (newer.length === 0) return [];
  const cutoff = timeMs(newer[newer.length - 1]!.time);
  const seen = new Set<string>();
  for (const l of known) {
    if (timeMs(l.time) < cutoff) break;
    seen.add(lineKey(l));
  }
  return newer.filter((l) => !seen.has(lineKey(l)));
}

export type TailAction = { type: "arrive"; lines: LogLine[]; base: LogLine[] } | { type: "pause" } | { type: "resume" } | { type: "reset" };

/**
 * Lines that arrive while following go on top. While paused (the reader scrolled away from the top) they wait in
 * `pending`, so nothing moves under the reader, until they resume.
 */
export function tailReducer(s: Tail, a: TailAction): Tail {
  switch (a.type) {
    case "arrive": {
      const fresh = newerOnly([...s.pending, ...s.live, ...a.base], a.lines);
      if (fresh.length === 0) return s;
      if (s.paused) return { ...s, pending: [...fresh, ...s.pending].slice(0, MAX_TAIL) };
      return { ...s, live: [...fresh, ...s.live].slice(0, MAX_TAIL) };
    }
    case "pause":
      return s.paused ? s : { ...s, paused: true };
    case "resume":
      return { live: [...s.pending, ...s.live].slice(0, MAX_TAIL), pending: [], paused: false };
    case "reset":
      return TAIL_START;
  }
}

/** Where the next poll starts: the newest line shown or waiting, else the start of the view. */
export function tailStart(s: Tail, base: LogLine[], fallback: number): string {
  return s.pending[0]?.time ?? s.live[0]?.time ?? base[0]?.time ?? new Date(fallback).toISOString();
}

export function shownLines(s: Tail, base: LogLine[]): LogLine[] {
  return s.live.length ? [...s.live, ...notInTail(s.live, base)] : base;
}

// Base lines newer than the tail's oldest (a refetch) are already in the tail.
function notInTail(live: LogLine[], base: LogLine[]): LogLine[] {
  const oldest = live[live.length - 1];
  if (!oldest) return base;
  const cutoff = timeMs(oldest.time);
  const seen = new Set(live.filter((l) => timeMs(l.time) <= cutoff + 1).map(lineKey));
  return base.filter((l) => !seen.has(lineKey(l)) && timeMs(l.time) <= cutoff + 1);
}

/** Up to `n` lines each side of `line`, oldest first, without the line itself. */
export function contextAround(line: LogLine, before: LogLine[] | undefined, after: LogLine[] | undefined, n: number): { before: LogLine[]; after: LogLine[] } {
  const id = lineId(line);
  const t = timeMs(line.time);
  const same = (l: LogLine) => lineId(l) === id && l.message === line.message;
  const b = (before ?? []).filter((l) => !same(l) && timeMs(l.time) <= t).slice(0, n).reverse();
  const a = [...(after ?? [])].sort((x, y) => timeMs(x.time) - timeMs(y.time)).filter((l) => !same(l) && timeMs(l.time) >= t).slice(0, n);
  return { before: b, after: a };
}

/** The view narrowed to a few minutes around a line, with the line open: a link that keeps showing it. */
export function permalinkView(v: View, line: LogLine, padMs = 5 * 60_000): View {
  const t = timeMs(line.time);
  return { ...v, range: { kind: "custom", start: new Date(t - padMs).toISOString(), end: new Date(t + padMs).toISOString() }, follow: false, line: lineId(line) };
}

const WILD = "<*>";

/** The message with its variable parts (anything holding a digit, or quoted) as <*>. */
export function patternOf(message: string): string {
  const out: string[] = [];
  for (const tok of message.replace(/"[^"]*"|'[^']*'/g, WILD).split(/\s+/)) {
    if (!tok) continue;
    const w = /\d/.test(tok) ? WILD + (/[:,;]$/.test(tok) ? tok.slice(-1) : "") : tok;
    if (w.startsWith(WILD) && out[out.length - 1] === WILD) out[out.length - 1] = w;
    else out.push(w);
  }
  return out.join(" ");
}

export type Pattern = { pattern: string; count: number; levels: Partial<Record<LogLevel, number>>; worst: LogLevel; services: string[]; example: LogLine };

const LEVEL_RANK = Object.fromEntries(LOG_LEVELS.map((l, i) => [l, i])) as Record<LogLevel, number>;

/** Lines grouped by pattern, most frequent first; the example is the newest line of each. */
export function groupPatterns(lines: LogLine[]): Pattern[] {
  const map = new Map<string, Pattern>();
  for (const l of lines) {
    const pattern = patternOf(l.message || l.raw);
    let p = map.get(pattern);
    if (!p) map.set(pattern, (p = { pattern, count: 0, levels: {}, worst: l.level, services: [], example: l }));
    p.count++;
    p.levels[l.level] = (p.levels[l.level] ?? 0) + 1;
    if (LEVEL_RANK[l.level] < LEVEL_RANK[p.worst]) p.worst = l.level;
    if (!p.services.includes(l.service)) p.services.push(l.service);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || LEVEL_RANK[a.worst] - LEVEL_RANK[b.worst] || a.pattern.localeCompare(b.pattern));
}

/** The longest fixed part of a pattern, to search for its lines. */
export function patternSearch(pattern: string): string {
  return pattern
    .split(WILD)
    .map((s) => s.trim().replace(/^[:,;]\s*/, ""))
    .reduce((a, b) => (b.length > a.length ? b : a), "")
    .slice(0, 200);
}

export type Column = "time" | "level" | "source";
export const COLUMNS: Column[] = ["time", "level", "source"];
export type Prefs = { sidebar: boolean; histogram: boolean; wrap: boolean; hidden: Column[]; detailWidth: number };
export const DEFAULT_PREFS: Prefs = { sidebar: true, histogram: true, wrap: false, hidden: [], detailWidth: 440 };
export const DETAIL_MIN = 320;
export const DETAIL_MAX = 900;

export const clampWidth = (w: number) => Math.round(Math.min(DETAIL_MAX, Math.max(DETAIL_MIN, w)));

export function readPrefs(raw: string | null): Prefs {
  try {
    const p = JSON.parse(raw ?? "{}") as Partial<Prefs>;
    const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
    return {
      sidebar: bool(p.sidebar, DEFAULT_PREFS.sidebar),
      histogram: bool(p.histogram, DEFAULT_PREFS.histogram),
      wrap: bool(p.wrap, DEFAULT_PREFS.wrap),
      hidden: Array.isArray(p.hidden) ? COLUMNS.filter((c) => p.hidden!.includes(c)) : [],
      detailWidth: typeof p.detailWidth === "number" && Number.isFinite(p.detailWidth) ? clampWidth(p.detailWidth) : DEFAULT_PREFS.detailWidth,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}
