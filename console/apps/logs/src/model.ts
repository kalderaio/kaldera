import { LOG_LEVELS, type LogFilters, type LogLevel, type LogVolume, type LogVolumeBy } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";

export const PRESETS = [
  { id: "15m", seconds: 15 * 60 },
  { id: "1h", seconds: 3600 },
  { id: "6h", seconds: 6 * 3600 },
  { id: "24h", seconds: 24 * 3600 },
  { id: "7d", seconds: 7 * 86400 },
] as const;
export type PresetId = (typeof PRESETS)[number]["id"];
export const DEFAULT_PRESET: PresetId = "1h";
export const MAX_RANGE_MS = 7 * 86400_000;
export const FOLLOW_MS = 10_000;

export type Range = { kind: "preset"; preset: PresetId } | { kind: "custom"; start: string; end: string | null };

export type Mode = "lines" | "patterns";

export type View = {
  range: Range;
  services: string[];
  stations: string[];
  notServices: string[];
  notStations: string[];
  levels: LogLevel[];
  q: string;
  requestId: string;
  by: Exclude<LogVolumeBy, "station">;
  follow: boolean;
  /** The open line, by lineId. */
  line: string;
  mode: Mode;
};

const KEYS = ["range", "start", "end", "service", "station", "not_service", "not_station", "level", "q", "request_id", "by", "follow", "line", "mode"];

/** Milliseconds of an RFC 3339 time; nanosecond fractions are cut to milliseconds. */
export function timeMs(iso: string): number {
  return Date.parse(iso.replace(/(\.\d{3})\d+/, "$1"));
}

const validTime = (v: string | null): v is string => !!v && !Number.isNaN(timeMs(v));
const unique = <T,>(xs: T[]) => [...new Set(xs)];
const names = (p: URLSearchParams, k: string) => unique(p.getAll(k).map((s) => s.trim()).filter(Boolean));

/** Levels in display order (worst first); every level is the same as none. */
export function normaliseLevels(levels: string[]): LogLevel[] {
  const set = new Set(levels);
  const out = LOG_LEVELS.filter((l) => set.has(l));
  return out.length === LOG_LEVELS.length ? [] : out;
}

export function parseView(p: URLSearchParams): View {
  const start = p.get("start");
  const end = p.get("end");
  const preset = PRESETS.find((x) => x.id === p.get("range"))?.id ?? DEFAULT_PRESET;
  return {
    range: validTime(start) ? { kind: "custom", start, end: validTime(end) ? end : null } : { kind: "preset", preset },
    services: names(p, "service"),
    stations: names(p, "station"),
    notServices: names(p, "not_service").filter((s) => !p.getAll("service").includes(s)),
    notStations: names(p, "not_station").filter((s) => !p.getAll("station").includes(s)),
    levels: normaliseLevels(p.getAll("level")),
    q: (p.get("q") ?? "").trim(),
    requestId: (p.get("request_id") ?? "").trim(),
    by: p.get("by") === "service" ? "service" : "level",
    follow: p.get("follow") === "1",
    line: (p.get("line") ?? "").trim(),
    mode: p.get("mode") === "patterns" ? "patterns" : "lines",
  };
}

/** The view as search params, keeping any params that are not the page's own. */
export function viewParams(v: View, base: URLSearchParams = new URLSearchParams()): URLSearchParams {
  const p = new URLSearchParams(base);
  for (const k of KEYS) p.delete(k);
  if (v.range.kind === "custom") {
    p.set("start", v.range.start);
    if (v.range.end) p.set("end", v.range.end);
  } else if (v.range.preset !== DEFAULT_PRESET) p.set("range", v.range.preset);
  for (const s of v.services) p.append("service", s);
  for (const s of v.stations) p.append("station", s);
  for (const s of v.notServices) p.append("not_service", s);
  for (const s of v.notStations) p.append("not_station", s);
  for (const l of normaliseLevels(v.levels)) p.append("level", l);
  if (v.q) p.set("q", v.q);
  if (v.requestId) p.set("request_id", v.requestId);
  if (v.by === "service") p.set("by", "service");
  if (v.follow && isLive(v)) p.set("follow", "1");
  if (v.line) p.set("line", v.line);
  if (v.mode === "patterns") p.set("mode", "patterns");
  return p;
}

export function updateView(p: URLSearchParams, patch: Partial<View>): URLSearchParams {
  return viewParams({ ...parseView(p), ...patch }, p);
}

export function isLive(v: Pick<View, "range">): boolean {
  return v.range.kind === "preset" || v.range.end === null;
}

export function presetSeconds(id: PresetId): number {
  return PRESETS.find((p) => p.id === id)!.seconds;
}

export function toFilters(v: View): LogFilters {
  const range: LogFilters =
    v.range.kind === "preset" ? { lastSeconds: presetSeconds(v.range.preset) } : { start: v.range.start, ...(v.range.end ? { end: v.range.end } : {}) };
  return {
    ...range,
    ...(v.services.length ? { services: v.services } : {}),
    ...(v.stations.length ? { stations: v.stations } : {}),
    ...(v.notServices.length ? { notServices: v.notServices } : {}),
    ...(v.notStations.length ? { notStations: v.notStations } : {}),
    ...(v.levels.length ? { levels: v.levels } : {}),
    ...(v.q ? { q: v.q } : {}),
    ...(v.requestId ? { requestId: v.requestId } : {}),
  };
}

/** Whether any filter beyond the range is set; `fixed` filters (a station page's own station) do not count. */
export function isFiltered(v: View, fixed: { station?: boolean } = {}): boolean {
  return (
    v.services.length > 0 || v.notServices.length > 0 || (!fixed.station && (v.stations.length > 0 || v.notStations.length > 0)) || v.levels.length > 0 || !!v.q || !!v.requestId
  );
}

export const CLEARED: Partial<View> = { services: [], stations: [], notServices: [], notStations: [], levels: [], q: "", requestId: "" };

export function resolveRange(r: Range, now: number): { start: number; end: number } {
  if (r.kind === "preset") return { start: now - presetSeconds(r.preset) * 1000, end: now };
  return { start: timeMs(r.start), end: r.end ? timeMs(r.end) : now };
}

export type RangeProblem = "reversed" | "tooLong" | null;

export function rangeProblem(start: number, end: number): RangeProblem {
  if (!(start < end)) return "reversed";
  return end - start > MAX_RANGE_MS ? "tooLong" : null;
}

/** A level is on when it is listed, or when none is (every level). At least one level stays on. */
export function toggleLevel(levels: LogLevel[], l: LogLevel): LogLevel[] {
  const on = levels.length ? levels : [...LOG_LEVELS];
  const next = on.includes(l) ? on.filter((x) => x !== l) : [...on, l];
  return next.length === 0 ? levels : normaliseLevels(next);
}

export const levelOn = (levels: LogLevel[], l: LogLevel) => levels.length === 0 || levels.includes(l);

export type LevelCounts = Record<LogLevel, number>;

export function levelCounts(v: Pick<LogVolume, "by" | "series"> | undefined): LevelCounts | null {
  if (!v || v.by !== "level") return null;
  const out = Object.fromEntries(LOG_LEVELS.map((l) => [l, 0])) as LevelCounts;
  for (const s of v.series) {
    const key = (LOG_LEVELS as readonly string[]).includes(s.key) ? (s.key as LogLevel) : "unknown";
    out[key] += s.counts.reduce((a, b) => a + b, 0);
  }
  return out;
}

export type VerdictKey = "verdictErrorsWarnings" | "verdictErrors" | "verdictWarnings" | "verdictQuiet" | "verdictNone" | "verdictChecking";

export function verdictOf(c: LevelCounts | null): { status: Freshness; key: VerdictKey; errors: number; warnings: number; total: number } {
  if (!c) return { status: "unknown", key: "verdictChecking", errors: 0, warnings: 0, total: 0 };
  const total = LOG_LEVELS.reduce((n, l) => n + c[l], 0);
  const { error: errors, warn: warnings } = c;
  const key: VerdictKey =
    total === 0 ? "verdictNone" : errors && warnings ? "verdictErrorsWarnings" : errors ? "verdictErrors" : warnings ? "verdictWarnings" : "verdictQuiet";
  const status: Freshness = total === 0 ? "unknown" : errors ? "stopped" : warnings ? "late" : "ok";
  return { status, key, errors, warnings, total };
}

export const OTHER = "\u0000other";

export type Bucket = { start: number; end: number; counts: number[]; total: number };
export type ChartData = { keys: string[]; buckets: Bucket[]; max: number; step: number; start: number; end: number };

/**
 * The volume as stacked bars. Levels stack worst first (errors at the base, where a spike is easiest to see);
 * services stack largest first, the smallest beyond `maxSeries` folded into one "other" series.
 */
export function chartData(v: LogVolume, maxSeries = 7): ChartData {
  const step = v.step_seconds * 1000;
  const start = timeMs(v.start);
  const end = timeMs(v.end);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  let series = v.series.map((s) => ({ key: s.key, counts: v.times.map((_, i) => s.counts[i] ?? 0) }));
  if (v.by === "level") {
    const rank = (k: string) => {
      const i = (LOG_LEVELS as readonly string[]).indexOf(k);
      return i < 0 ? LOG_LEVELS.length : i;
    };
    series.sort((a, b) => rank(a.key) - rank(b.key));
  } else {
    series.sort((a, b) => sum(b.counts) - sum(a.counts) || a.key.localeCompare(b.key));
    if (series.length > maxSeries) {
      const rest = series.slice(maxSeries - 1);
      series = [...series.slice(0, maxSeries - 1), { key: OTHER, counts: v.times.map((_, i) => sum(rest.map((s) => s.counts[i]!))) }];
    }
  }
  const buckets = v.times.map((t, i) => {
    const counts = series.map((s) => s.counts[i]!);
    const b = timeMs(t);
    return { start: b, end: Math.min(b + step, end), counts, total: sum(counts) };
  });
  return { keys: series.map((s) => s.key), buckets, max: Math.max(0, ...buckets.map((b) => b.total)), step, start, end };
}

/** The range covering buckets `from` to `to` (either order), to narrow the view to what was picked. */
export function bucketRange(c: Pick<ChartData, "buckets">, from: number, to: number): Range | null {
  const a = c.buckets[Math.min(from, to)];
  const b = c.buckets[Math.max(from, to)];
  if (!a || !b) return null;
  return { kind: "custom", start: new Date(a.start).toISOString(), end: new Date(b.end).toISOString() };
}

export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(v: string): number {
  return v ? new Date(v).getTime() : Number.NaN;
}
