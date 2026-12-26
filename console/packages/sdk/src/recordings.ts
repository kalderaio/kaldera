/** Station camera buffers and the clips asked of them (the live service's recordings). */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

export const RECORDINGS_API = "/api/live/v1/recordings";
/** Every recordings query starts with this key; a write reads them all again. */
export const RECORDINGS_KEY = ["recordings"] as const;

const num = z.union([z.number(), z.string()]).transform((v) => Number(v));
const str = z.string().nullish().transform((v) => v ?? "");
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(s: T) => z.array(s).nullish().transform((v) => v ?? []);

export const recordingIndexSchema = z.object({
  sid: z.string(),
  source: z.enum(["agent", "nvr"]),
  oldest: opt(z.string()),
  newest: opt(z.string()),
  files: num,
  bytes: num,
  spans: list(z.object({ from: z.string(), to: z.string() })),
  state: z.enum(["recording", "idle", "failed"]),
  detail: str,
});
export type RecordingIndex = z.infer<typeof recordingIndexSchema>;

export const bufferStationSchema = z.object({ station_id: z.string(), online: z.boolean(), last_seen: opt(z.string()), recordings: list(recordingIndexSchema) });
export type BufferStation = z.infer<typeof bufferStationSchema>;
const buffersSchema = z.object({ stations: list(bufferStationSchema) });

export const CLIP_STATES = ["queued", "waiting", "uploading", "done", "partial", "missing", "failed", "cancelled", "expired"] as const;
export type ClipState = (typeof CLIP_STATES)[number];

export const CLIP_REASONS = [
  "no_recording", "bad_window", "upload_rejected", "folder_unreadable", "upload_retrying", "aged_out", "not_recorded", "part_covered",
  "no_buffer", "not_finished", "cancelled",
] as const;
export type ClipReason = (typeof CLIP_REASONS)[number];

export const clipSchema = z.object({
  id: z.string(),
  sid: z.string(),
  station_id: str,
  from: z.string(),
  to: z.string(),
  reason: z.enum(["event", "alarm", "manual"]),
  ref: str,
  title: str,
  keep: z.boolean(),
  requested_by: str,
  requested_at: z.string(),
  state: z.enum(CLIP_STATES),
  state_reason: str,
  files: num,
  sent: num,
  bytes: num,
  detail: str,
  updated_at: opt(z.string()),
});
export type Clip = z.infer<typeof clipSchema>;
const clipsSchema = z.object({ clips: list(clipSchema) });

/** Clip states in which the station still has work to do. */
export const isActive = (s: ClipState) => s === "queued" || s === "waiting" || s === "uploading";
export const hasFiles = (s: ClipState) => s === "done" || s === "partial";

export const CLIP_TONE: Record<ClipState, "ok" | "warn" | "bad" | "info" | "neutral"> = {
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

export const useBuffers = (enabled = true) =>
  useQuery({ queryKey: [...RECORDINGS_KEY, "buffers"], queryFn: () => apiFetch(`${RECORDINGS_API}/buffers`, buffersSchema), enabled, refetchInterval: 30_000, placeholderData: keepPreviousData });

const fetchClips = async (q: Record<string, string>) => (await apiFetch(`${RECORDINGS_API}/clips?${new URLSearchParams(q)}`, clipsSchema)).clips;

export const useClips = (limit = 200) =>
  useQuery({ queryKey: [...RECORDINGS_KEY, "clips", limit], queryFn: () => fetchClips({ limit: String(limit) }), refetchInterval: 10_000, placeholderData: keepPreviousData });

/** The clips whose window overlaps [from, to), read again while one is on its way. */
export const useClipsBetween = (from: string, to: string, enabled = true) =>
  useQuery({
    queryKey: [...RECORDINGS_KEY, "clips", from, to],
    queryFn: () => fetchClips({ from, to, limit: "2000" }),
    enabled,
    refetchInterval: (q) => (q.state.data?.some((c) => isActive(c.state)) ? 10_000 : false),
  });

export function useRecordingsWrite<A, T>(fn: (a: A) => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: RECORDINGS_KEY }) });
}

export type ClipRequest = { sid: string; from: string; to: string; keep: boolean; note?: string };
export const useRequestClip = () => useRecordingsWrite((b: ClipRequest) => apiFetch(`${RECORDINGS_API}/clips`, clipSchema, { method: "POST", body: JSON.stringify(b) }));
export const useKeepClip = () =>
  useRecordingsWrite((a: { id: string; keep: boolean }) => apiFetch(`${RECORDINGS_API}/clips/${encodeURIComponent(a.id)}/keep`, clipSchema, { method: "PUT", body: JSON.stringify({ keep: a.keep }) }));
