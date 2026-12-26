import { dayStart, wallInstant, wallTime } from "@openkaldera/app-sdk";
import type { MediaStream } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";

/** A camera is late after this many missed intervals, and stopped after STOPPED_AFTER. */
export const LATE_AFTER = 3;
export const STOPPED_AFTER = 12;
/** Uploads come in batches at the collector's pace; this much slack is never late. */
const SLACK_S = 90;

export const ageOf = (s: MediaStream, now: number): number | null => (s.latest ? Math.max(0, (now - Date.parse(s.latest.start)) / 1000) : null);

export function cameraState(s: MediaStream, now: number): Freshness {
  const age = ageOf(s, now);
  if (age === null) return "unknown";
  // A file is stamped with its start, so the newest one is a full interval old when the next is due.
  const late = s.segment_seconds * LATE_AFTER + SLACK_S;
  if (age <= late) return "ok";
  return age <= s.segment_seconds * STOPPED_AFTER + SLACK_S ? "late" : "stopped";
}

const RANK: Record<Freshness, number> = { stopped: 0, late: 1, unknown: 2, ok: 3 };

export function sortCameras(list: MediaStream[], now: number): MediaStream[] {
  return [...list].sort((a, b) => RANK[cameraState(a, now)] - RANK[cameraState(b, now)] || a.station.localeCompare(b.station) || a.sid.localeCompare(b.sid));
}

export type WallVerdict =
  | { kind: "none" }
  | { kind: "ok"; cameras: number }
  | { kind: "problems"; status: Freshness; problems: { stream: MediaStream; status: Freshness }[] };

/** A camera that never sent anything is left to its tile. */
export function wallVerdict(list: MediaStream[], now: number): WallVerdict {
  if (list.length === 0) return { kind: "none" };
  const problems = list.map((s) => ({ stream: s, status: cameraState(s, now) })).filter((p) => p.status === "late" || p.status === "stopped");
  if (problems.length === 0) return { kind: "ok", cameras: list.length };
  problems.sort((a, b) => RANK[a.status] - RANK[b.status]);
  return { kind: "problems", status: problems[0]!.status, problems };
}

export function cameraName(s: Pick<MediaStream, "sensor" | "station" | "sid">): string {
  if (s.sensor) return s.sensor;
  const p = s.sid.replace(/^FDSN:/, "").split("_");
  return `${s.station} ${p.slice(2).join("")}`.trim();
}

export const isStill = (s: Pick<MediaStream, "kind">) => s.kind === "image";

const HOUR = 3600_000;

/** A calendar day ("2026-11-29") of the display time zone as ISO instants. */
export function dayWindow(day: string): { from: string; to: string } {
  const start = wallInstant(day);
  return { from: new Date(start).toISOString(), to: new Date(dayStart(start, 1)).toISOString() };
}

export const localDay = (t: number = Date.now()): string => wallTime(t).slice(0, 10);

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);

/** The whole UTC hour a day's hour bars start at: before midnight in a zone that is not whole hours from UTC. */
export const firstHour = (day: string): number => Math.floor(wallInstant(day) / HOUR) * HOUR;

export type Slot = { start: number; files: number; expected: number };

/** Every bucket is present so empty ones show as gaps; nothing is expected before `since` or after now. */
export function slots(buckets: { start: string; files: number }[], from: string, to: string, bucketS: number, intervalS: number, now: number, since: string | null = null): Slot[] {
  const begin = since ? Date.parse(since) : -Infinity;
  const have = new Map(buckets.map((b) => [Date.parse(b.start), b.files]));
  const start = Math.floor(Date.parse(from) / 1000 / bucketS) * bucketS * 1000;
  const end = Date.parse(to);
  const out: Slot[] = [];
  for (let t = start; t < end; t += bucketS * 1000) {
    const span = Math.max(0, Math.min(t + bucketS * 1000, now) - Math.max(t, begin)) / 1000;
    out.push({ start: t, files: have.get(t) ?? 0, expected: Math.floor(span / intervalS) });
  }
  return out;
}

/** null when no files were expected. */
export function coverage(s: Slot[]): number | null {
  const expected = s.reduce((n, x) => n + x.expected, 0);
  if (expected === 0) return null;
  return Math.min(1, s.reduce((n, x) => n + Math.min(x.files, x.expected), 0) / expected);
}

/** Hours. */
export const PRESETS = [1, 6, 24, 24 * 7] as const;

/** A year is estimated as the last 24 hours × 365. */
export function storageSummary(list: MediaStream[]) {
  const bytes = list.reduce((n, s) => n + s.bytes, 0);
  const files = list.reduce((n, s) => n + s.files, 0);
  const day = list.reduce((n, s) => n + s.bytes_24h, 0);
  const rows = [...list]
    .sort((a, b) => b.bytes - a.bytes || a.sid.localeCompare(b.sid))
    .map((s) => ({ stream: s, share: bytes ? s.bytes / bytes : 0, perYear: s.bytes_24h * 365 }));
  return { bytes, files, day, perYear: day * 365, rows };
}

/** Per UTC day, every day of the window present (empty days as 0). */
export function bytesPerDay(streams: { buckets: { start: string; bytes: number }[] }[], from: string, to: string): { day: string; bytes: number }[] {
  const sum = new Map<string, number>();
  for (const s of streams) for (const b of s.buckets) sum.set(b.start.slice(0, 10), (sum.get(b.start.slice(0, 10)) ?? 0) + b.bytes);
  const out: { day: string; bytes: number }[] = [];
  const end = Date.parse(to);
  for (let t = Date.parse(from.slice(0, 10) + "T00:00:00Z"); t < end; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push({ day, bytes: sum.get(day) ?? 0 });
  }
  return out;
}
