import type { BufferStation, Clip, MediaStream } from "@openkaldera/sdk";
import type { EventFile } from "../api";

const MIN_PAD_MS = 5 * 60_000;
const MAX_PAD_MS = 2 * 3600_000;
const CLIP_BEFORE_MS = 60_000;
const CLIP_AFTER_MS = 4 * 60_000;
const MAX_CLIP_MS = 3600_000;

export type Span = { from: number; to: number };

/** The time to show a camera's pictures of: the event with room for at least two pictures either side. */
export function pictureSpan(start: number, durationS: number, cam: Pick<MediaStream, "segment_seconds">): Span {
  const pad = Math.min(MAX_PAD_MS, Math.max(MIN_PAD_MS, 2000 * cam.segment_seconds));
  return { from: start - pad, to: start + durationS * 1000 + pad };
}

/** The window to ask a station's buffer for. */
export function clipSpan(start: number, durationS: number): Span {
  const from = start - CLIP_BEFORE_MS;
  return { from, to: Math.min(from + MAX_CLIP_MS, start + durationS * 1000 + CLIP_AFTER_MS) };
}

type Site = { kind: string; code?: string | null; monitors: string[] };

/** The cameras of the volcano's stations; all of them while the network does not say which stations watch it. */
export function volcanoStreams<T extends Pick<MediaStream, "station">>(streams: T[], sites: Site[] | undefined, volcano: string): T[] {
  const own = new Set((sites ?? []).filter((s) => s.code && s.monitors.includes(volcano)).map((s) => s.code));
  return own.size ? streams.filter((s) => own.has(s.station)) : streams;
}

/** Cameras whose station still holds the start of the event and that no usable clip covers. */
export function gettable(stations: BufferStation[], clips: Clip[], sids: string[], start: number): string[] {
  const asked = new Set(clips.filter((c) => c.state !== "cancelled" && c.state !== "failed" && Date.parse(c.from) <= start && start < Date.parse(c.to)).map((c) => c.sid));
  return stations
    .filter((s) => s.online)
    .flatMap((s) => s.recordings)
    .filter((r) => sids.includes(r.sid) && !asked.has(r.sid) && r.spans.some((x) => Date.parse(x.from) <= start && start < Date.parse(x.to)))
    .map((r) => r.sid);
}

export const isSaved = (files: EventFile[], sid: string, start: string) => files.some((f) => f.camera === sid && Date.parse(f.captured_at) === Date.parse(start));

/** "+1:05" from the start of the event. */
export function offsetText(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${ms < 0 && s > 0 ? "−" : "+"}${h ? `${h}:${two(m)}` : m}:${two(s % 60)}`;
}
