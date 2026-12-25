import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const RECORDINGS_API = "/api/live/v1/recordings";

const num = z.union([z.number(), z.string()]).transform((v) => Number(v));
const str = z.string().nullish().transform((v) => v ?? "");
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(s: T) => z.array(s).nullish().transform((v) => v ?? []);
const days = z.number().int().nullable();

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

export type RetentionClass = "still" | "clip" | "event";
const policySchema = z.object({ cold_after_days: z.number().int(), delete_after_days: z.number().int() });
export type ClassPolicy = z.infer<typeof policySchema>;

export const defaultsSchema = z.object({
  classes: z.object({ still: policySchema, clip: policySchema, event: policySchema }),
  delete_delay_days: z.number().int(),
  capacity_bytes: num,
});
export type RetentionDefaults = z.infer<typeof defaultsSchema>;

export const overrideSchema = z.object({ sid: z.string(), cold_after_days: opt(days), delete_after_days: opt(days), updated_by: str, updated_at: opt(z.string()) });
export type Override = z.infer<typeof overrideSchema>;
const retentionSchema = z.object({ defaults: defaultsSchema, overrides: list(overrideSchema) });
export type Retention = z.infer<typeof retentionSchema>;

export const SEVERITIES = ["", "low", "medium", "high", "critical"] as const;
export const ruleSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
  volcano: z.string(),
  sids: list(z.string()),
  source: z.enum(["seismic", "alarm"]),
  event_types: list(z.string()),
  min_magnitude: opt(z.number()),
  alarm_sources: list(z.string()),
  min_severity: z.enum(SEVERITIES).nullish().transform((v) => v ?? ""),
  pre_seconds: z.number(),
  post_seconds: z.number(),
  keep: z.boolean(),
});
export type Rule = z.infer<typeof ruleSchema>;
const rulesSchema = z.object({ rules: list(ruleSchema), updated_by: str, updated_at: opt(z.string()) });
export type Rules = z.infer<typeof rulesSchema>;

export const DELETION_STATES = ["pending", "done", "cancelled", "kept"] as const;
export type DeletionState = (typeof DELETION_STATES)[number];
export const deletionSchema = z.object({
  id: z.string(),
  sid: z.string(),
  sha256: z.string(),
  start: z.string(),
  size: num,
  class: z.enum(["still", "clip", "event"]),
  action: z.enum(["cold", "delete"]),
  state: z.enum(DELETION_STATES),
  due_at: z.string(),
  decided_at: opt(z.string()),
  done_at: opt(z.string()),
  by: str,
  reason: str,
});
export type Deletion = z.infer<typeof deletionSchema>;
const deletionsSchema = z.object({ deletions: list(deletionSchema) });

const enc = encodeURIComponent;
const KEY = ["recordings"] as const;

export const useRetention = (enabled = true) =>
  useQuery({ queryKey: [...KEY, "retention"], queryFn: () => apiFetch(`${RECORDINGS_API}/retention`, retentionSchema), enabled, staleTime: 30_000 });

export const useBuffers = () => useQuery({ queryKey: [...KEY, "buffers"], queryFn: () => apiFetch(`${RECORDINGS_API}/buffers`, buffersSchema), refetchInterval: 30_000, placeholderData: keepPreviousData });

export const useClips = (limit = 200) =>
  useQuery({
    queryKey: [...KEY, "clips", limit],
    queryFn: async () => (await apiFetch(`${RECORDINGS_API}/clips?${new URLSearchParams({ limit: String(limit) })}`, clipsSchema)).clips,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

export const useRules = () => useQuery({ queryKey: [...KEY, "rules"], queryFn: () => apiFetch(`${RECORDINGS_API}/rules`, rulesSchema) });

export const useDeletions = (state: DeletionState | "all") =>
  useQuery({
    queryKey: [...KEY, "deletions", state],
    queryFn: async () => (await apiFetch(`${RECORDINGS_API}/deletions?${new URLSearchParams({ state, limit: "500" })}`, deletionsSchema)).deletions,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });

function useWrite<A, T>(fn: (a: A) => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: KEY }) });
}

export type ClipRequest = { sid: string; from: string; to: string; keep: boolean; note?: string };
export const useRequestClip = () => useWrite((b: ClipRequest) => apiFetch(`${RECORDINGS_API}/clips`, clipSchema, { method: "POST", body: JSON.stringify(b) }));
export const useKeepClip = () => useWrite((a: { id: string; keep: boolean }) => apiFetch(`${RECORDINGS_API}/clips/${enc(a.id)}/keep`, clipSchema, { method: "PUT", body: JSON.stringify({ keep: a.keep }) }));
export const useCancelClip = () => useWrite((id: string) => apiFetch(`${RECORDINGS_API}/clips/${enc(id)}`, clipSchema, { method: "DELETE" }));

export type OverrideBody = { cold_after_days: number | null; delete_after_days: number | null };
export const useSaveOverride = () =>
  useWrite((a: { sid: string; body: OverrideBody }) => apiFetch(`${RECORDINGS_API}/retention/${enc(a.sid)}`, overrideSchema, { method: "PUT", body: JSON.stringify(a.body) }));
export const useResetOverride = () => useWrite((sid: string) => apiFetch(`${RECORDINGS_API}/retention/${enc(sid)}`, z.unknown(), { method: "DELETE" }));

export const useSaveRules = () => useWrite((rules: Rule[]) => apiFetch(`${RECORDINGS_API}/rules`, rulesSchema, { method: "PUT", body: JSON.stringify({ rules }) }));

export const useCancelDeletion = () => useWrite((id: string) => apiFetch(`${RECORDINGS_API}/deletions/${enc(id)}/cancel`, deletionSchema, { method: "POST" }));
