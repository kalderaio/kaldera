/** The events service's assessment documents, parsed at the boundary. */
import { z } from "zod";

export const BASE = "/api/events/v1";

const str = z.string().nullish().transform((v) => v ?? "");
const num = z.number().nullish().transform((v) => v ?? null);

export const LEVELS = ["normal", "waspada", "siaga", "awas"] as const;
export type Level = (typeof LEVELS)[number];
const level = z.enum(LEVELS).nullish().transform((v) => v ?? null);

export const KINDS = ["daily", "weekly", "special"] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ["draft", "in_review", "published", "withdrawn"] as const;
export type Status = (typeof STATUSES)[number];

export const seismicitySchema = z.object({
  bin: z.string(),
  bins: z.array(z.string()),
  types: z.array(z.string()).nullish().transform((v) => v ?? []),
  counts: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}),
  energy_j: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}),
  total: z.object({ counts: z.array(z.number()), energy_j: z.array(z.number()) }),
  largest: z.object({ id: z.string(), time: z.string(), type: z.string(), magnitude: z.number(), magnitude_type: str }).nullish().transform((v) => v ?? null),
  awaiting_review: z.number().nullish().transform((v) => v ?? 0),
});

const totalsSchema = z.object({
  events: z.number(),
  energy_j: z.number(),
  by_type: z.record(z.string(), z.number()).nullish().transform((v) => v ?? {}),
});

export const hypocentreSchema = z.object({
  id: z.string(),
  time: z.string(),
  type: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  depth_km: z.number(),
  magnitude: num,
});

export const alertSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  severity: z.string(),
  measure: z.string(),
  state: z.string(),
  started_at: z.string(),
  resolved_at: z.string().nullish().transform((v) => v ?? null),
  value: z.number(),
  peak: z.number().nullish().transform((v) => v ?? null),
  threshold: z.number(),
});

export const snapshotSchema = z.object({
  computed_at: z.string(),
  bin: z.enum(["hour", "day"]),
  seismicity: seismicitySchema,
  totals: totalsSchema,
  previous: totalsSchema.extend({ start: z.string(), end: z.string() }),
  hypocentres: z.object({
    located: z.number(),
    depth_min_km: num,
    depth_median_km: num,
    depth_max_km: num,
    rows: z.array(hypocentreSchema).nullish().transform((v) => v ?? []),
  }),
  alerts: z.array(alertSchema).nullish().transform((v) => v ?? []),
});

export const transitionSchema = z.object({
  seq: z.number(),
  at: z.string(),
  actor: z.string(),
  transition: z.string(),
  comment: str,
});

export const assessmentSchema = z.object({
  name: str,
  id: z.string(),
  volcano: z.string(),
  kind: z.enum(KINDS),
  period_start: z.string(),
  period_end: z.string(),
  timezone: z.string(),
  status: z.enum(STATUSES),
  version: z.number(),
  author: str,
  created_at: z.string(),
  updated_at: z.string(),
  summary_id: str,
  summary_en: str,
  interpretation_id: str,
  interpretation_en: str,
  recommendations_id: str,
  recommendations_en: str,
  level,
  level_before: level,
  reviewer: str,
  published_at: z.string().nullish().transform((v) => v ?? null),
  withdrawn_at: z.string().nullish().transform((v) => v ?? null),
  withdraw_reason: str,
  self_published: z.boolean().nullish().transform((v) => v ?? false),
  snapshot: snapshotSchema.nullish().transform((v) => v ?? null),
  transitions: z.array(transitionSchema).nullish().transform((v) => v ?? []),
});

export const levelChangeSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  volcano: z.string(),
  level: z.enum(LEVELS),
  previous: level,
  at: z.string(),
  assessment_id: str,
  by: str,
});

export const levelsSchema = z.object({
  current: z.object({ level: z.enum(LEVELS), since: z.string(), assessment_id: str, by: str }).nullish().transform((v) => v ?? null),
  history: z.array(levelChangeSchema).nullish().transform((v) => v ?? []),
});

export const volcanoSchema = z.object({ id: z.string(), display_name: z.string(), timezone: z.string() }).passthrough();

export const eventTypeSchema = z.object({ code: z.string(), name_en: z.string(), name_id: str, color: z.string(), sort: z.number().nullish(), active: z.boolean().nullish() });

export type Assessment = z.infer<typeof assessmentSchema>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type LevelChange = z.infer<typeof levelChangeSchema>;
export type Levels = z.infer<typeof levelsSchema>;
export type Volcano = z.infer<typeof volcanoSchema>;
export type EventType = z.infer<typeof eventTypeSchema>;
export type Hypocentre = z.infer<typeof hypocentreSchema>;
export type AssessmentAlert = z.infer<typeof alertSchema>;

/** The editable text and the proposed level (PUT /v1/assessments/{id}). */
export type AssessmentText = Pick<Assessment, "summary_id" | "summary_en" | "interpretation_id" | "interpretation_en" | "recommendations_id" | "recommendations_en" | "level">;

export const TEXT_FIELDS = ["summary_id", "summary_en", "interpretation_id", "interpretation_en", "recommendations_id", "recommendations_en"] as const;

export function textOf(a: Assessment): AssessmentText {
  return {
    summary_id: a.summary_id,
    summary_en: a.summary_en,
    interpretation_id: a.interpretation_id,
    interpretation_en: a.interpretation_en,
    recommendations_id: a.recommendations_id,
    recommendations_en: a.recommendations_en,
    level: a.level,
  };
}
