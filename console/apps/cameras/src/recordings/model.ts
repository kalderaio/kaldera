import { CLIP_REASONS, type BufferStation, type ClassPolicy, type Clip, type ClipReason, type ClipState, type Override, type RecordingIndex, type RetentionDefaults, type Rule } from "./api";

export const MAX_CLIP_MS = 3_600_000;
const DAY = 86_400_000;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const fracAt = (t: number, from: number, to: number) => (to > from ? clamp01((t - from) / (to - from)) : 0);
export const timeAt = (f: number, from: number, to: number) => from + clamp01(f) * (to - from);

export type Box = { left: number; width: number };

/** Spans as fractions of the window, clipped to it, sorted and merged where they touch or overlap. */
export function spanBoxes(spans: { from: string; to: string }[], from: number, to: number): Box[] {
  const parts = spans
    .map((s) => [Math.max(from, Date.parse(s.from)), Math.min(to, Date.parse(s.to))] as const)
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of parts) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged.map(([a, b]) => ({ left: fracAt(a, from, to), width: fracAt(b, from, to) - fracAt(a, from, to) }));
}

/** The holes between covered boxes (and before the first and after the last), as fractions. */
export function gapBoxes(boxes: Box[]): Box[] {
  const out: Box[] = [];
  let at = 0;
  for (const b of boxes) {
    if (b.left > at) out.push({ left: at, width: b.left - at });
    at = Math.max(at, b.left + b.width);
  }
  if (at < 1) out.push({ left: at, width: 1 - at });
  return out.filter((g) => g.width > 1e-6);
}

export const covered = (boxes: Box[]) => boxes.reduce((n, b) => n + b.width, 0);

export type BufferRow = RecordingIndex & { station_id: string; online: boolean; last_seen: string | null };

export const bufferRows = (stations: BufferStation[]): BufferRow[] =>
  stations
    .flatMap((s) => s.recordings.map((r) => ({ ...r, station_id: s.station_id, online: s.online, last_seen: s.last_seen })))
    .sort((a, b) => a.station_id.localeCompare(b.station_id) || a.sid.localeCompare(b.sid));

/** One window for every band, from the oldest recording held (at most `maxDays` back, at least an hour) to now. */
export function bandWindow(rows: BufferRow[], now: number, maxDays = 14): { from: number; to: number } {
  const starts = rows.flatMap((r) => [r.oldest, ...r.spans.map((s) => s.from)]).filter((v): v is string => !!v).map(Date.parse).filter(Number.isFinite);
  const oldest = starts.length ? Math.min(...starts) : now - DAY;
  return { from: Math.min(now - 3_600_000, Math.max(oldest, now - maxDays * DAY)), to: now };
}

export type WindowError = "order" | "tooLong" | "future";

export function clipWindowError(from: number, to: number, now: number): WindowError | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return "order";
  if (to - from > MAX_CLIP_MS) return "tooLong";
  if (to > now + MAX_CLIP_MS) return "future";
  return null;
}

/** A dragged range in time order, cut to the longest clip from where the drag started. */
export function dragWindow(startT: number, endT: number): { from: number; to: number } {
  if (endT >= startT) return { from: startT, to: Math.min(endT, startT + MAX_CLIP_MS) };
  return { from: Math.max(endT, startT - MAX_CLIP_MS), to: startT };
}

export const ACTIVE: readonly ClipState[] = ["queued", "waiting", "uploading"];
export const isActive = (s: ClipState) => ACTIVE.includes(s);
export const hasFiles = (s: ClipState) => s === "done" || s === "partial";

export type ClipGroup = "all" | "active" | "finished" | "problems";
export function clipGroup(s: ClipState): Exclude<ClipGroup, "all"> {
  if (isActive(s)) return "active";
  if (s === "done" || s === "cancelled") return "finished";
  return "problems";
}

export type Tone = "ok" | "warn" | "bad" | "info" | "neutral";
export const CLIP_TONE: Record<ClipState, Tone> = {
  queued: "neutral",
  waiting: "info",
  uploading: "info",
  done: "ok",
  partial: "warn",
  missing: "bad",
  failed: "bad",
  cancelled: "neutral",
  expired: "bad",
};

export type StreamClass = "still" | "clip";
export const classOfKind = (kind: string): StreamClass => (kind === "image" ? "still" : "clip");

export type Effective = { cold: number; delete: number; coldSet: boolean; deleteSet: boolean };

export function effective(defaults: RetentionDefaults, override: Override | undefined, cls: StreamClass): Effective {
  const d: ClassPolicy = defaults.classes[cls];
  const cold = override?.cold_after_days ?? null;
  const del = override?.delete_after_days ?? null;
  return { cold: cold ?? d.cold_after_days, delete: del ?? d.delete_after_days, coldSet: cold !== null, deleteSet: del !== null };
}

/** A blank field is the class default (null); otherwise a whole number of days, 0 for never. */
export function parseDays(v: string): number | null | undefined {
  const s = v.trim();
  if (s === "") return null;
  if (!/^\d+$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 36_500 ? n : undefined;
}

export type OverrideError = "days" | "coldAfterDelete";
export function overrideError(cold: number | null | undefined, del: number | null | undefined, cls: ClassPolicy): OverrideError | null {
  if (cold === undefined || del === undefined) return "days";
  const c = cold ?? cls.cold_after_days;
  const d = del ?? cls.delete_after_days;
  return c > 0 && d > 0 && c >= d ? "coldAfterDelete" : null;
}

/** Comma- or newline-separated words, trimmed, without repeats. */
export const splitList = (v: string): string[] => [...new Set(v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];

export type RuleError = "volcano" | "cameras" | "seconds" | "window" | "magnitude";

export function ruleErrors(r: Rule): RuleError[] {
  const out: RuleError[] = [];
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(r.volcano.trim())) out.push("volcano");
  if (r.sids.length === 0) out.push("cameras");
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  if (!whole(r.pre_seconds) || !whole(r.post_seconds)) out.push("seconds");
  else if (r.pre_seconds + r.post_seconds === 0 || (r.pre_seconds + r.post_seconds) * 1000 > MAX_CLIP_MS) out.push("window");
  if (r.source === "seismic" && r.min_magnitude !== null && (!Number.isFinite(r.min_magnitude) || r.min_magnitude < -3 || r.min_magnitude > 10)) out.push("magnitude");
  return out;
}

export function newRule(volcano: string, sids: string[], id = `rule-${Math.random().toString(36).slice(2, 10)}`): Rule {
  return { id, enabled: true, volcano, sids, source: "seismic", event_types: [], min_magnitude: null, alarm_sources: [], min_severity: "", pre_seconds: 60, post_seconds: 240, keep: true };
}

/** "user:ana@site" reads as "ana@site". */
export const who = (principal: string) => principal.replace(/^(user|service):/, "");

/** The clip's translatable state reason; an unknown or blank one leaves the free-text detail to show. */
export const clipReason = (c: Pick<Clip, "state_reason">): ClipReason | null =>
  (CLIP_REASONS as readonly string[]).includes(c.state_reason) ? (c.state_reason as ClipReason) : null;
