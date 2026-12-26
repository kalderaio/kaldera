import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, clipSchema, RECORDINGS_API, RECORDINGS_KEY as KEY, useRecordingsWrite } from "@openkaldera/sdk";

export { CLIP_REASONS, CLIP_STATES, useBuffers, useClips, useKeepClip, useRequestClip } from "@openkaldera/sdk";
export type { BufferStation, Clip, ClipReason, ClipState, RecordingIndex } from "@openkaldera/sdk";

const num = z.union([z.number(), z.string()]).transform((v) => Number(v));
const str = z.string().nullish().transform((v) => v ?? "");
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(s: T) => z.array(s).nullish().transform((v) => v ?? []);
const days = z.number().int().nullable();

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

export const useRetention = (enabled = true) =>
  useQuery({ queryKey: [...KEY, "retention"], queryFn: () => apiFetch(`${RECORDINGS_API}/retention`, retentionSchema), enabled, staleTime: 30_000 });

export const useRules = () => useQuery({ queryKey: [...KEY, "rules"], queryFn: () => apiFetch(`${RECORDINGS_API}/rules`, rulesSchema) });

export const useDeletions = (state: DeletionState | "all") =>
  useQuery({
    queryKey: [...KEY, "deletions", state],
    queryFn: async () => (await apiFetch(`${RECORDINGS_API}/deletions?${new URLSearchParams({ state, limit: "500" })}`, deletionsSchema)).deletions,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });

export const useCancelClip = () => useRecordingsWrite((id: string) => apiFetch(`${RECORDINGS_API}/clips/${enc(id)}`, clipSchema, { method: "DELETE" }));

export type OverrideBody = { cold_after_days: number | null; delete_after_days: number | null };
export const useSaveOverride = () =>
  useRecordingsWrite((a: { sid: string; body: OverrideBody }) => apiFetch(`${RECORDINGS_API}/retention/${enc(a.sid)}`, overrideSchema, { method: "PUT", body: JSON.stringify(a.body) }));
export const useResetOverride = () => useRecordingsWrite((sid: string) => apiFetch(`${RECORDINGS_API}/retention/${enc(sid)}`, z.unknown(), { method: "DELETE" }));

export const useSaveRules = () => useRecordingsWrite((rules: Rule[]) => apiFetch(`${RECORDINGS_API}/rules`, rulesSchema, { method: "PUT", body: JSON.stringify({ rules }) }));

export const useCancelDeletion = () => useRecordingsWrite((id: string) => apiFetch(`${RECORDINGS_API}/deletions/${enc(id)}/cancel`, deletionSchema, { method: "POST" }));
