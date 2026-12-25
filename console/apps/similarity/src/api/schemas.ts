import { z } from "zod";

const num = z.number();
const nnum = z.number().nullish().transform((v) => v ?? null);
const nstr = z.string().nullish().transform((v) => v ?? null);

export const settingsSchema = z.object({
  volcano: z.string(),
  enabled: z.boolean(),
  stations: z.array(z.string()),
  channel: z.string(),
  band_hz: z.tuple([num, num]),
  phase: z.string(),
  pre_s: num,
  post_s: num,
  max_lag_s: num,
  cc_threshold: num,
  min_stations: num,
  lookback_days: num,
  match: z.object({ mad_multiplier: num, min_stations: num, lag_s: num }),
  alarm: z.object({ window_h: num, baseline_days: num, factor: num, min_events: num }),
  signature: z.string(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const volcanoSchema = z.object({ id: z.string(), display_name: z.string(), enabled: z.boolean(), settings: settingsSchema, families: num, templates: num });
export type Volcano = z.infer<typeof volcanoSchema>;

export const runSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  mode: z.enum(["batch", "continuous"]),
  templates: z.array(z.string()),
  start: z.string(),
  end: z.string(),
  post: z.boolean(),
  status: z.enum(["queued", "running", "done", "failed", "cancelled"]),
  progress: num,
  cursor: nstr,
  stats: z.record(z.string(), z.unknown()).nullish().transform((v) => v ?? {}),
  error: z.string().nullish().transform((v) => v ?? ""),
  created_by: z.string(),
  created_at: z.string(),
  started_at: nstr,
  finished_at: nstr,
});
export type Run = z.infer<typeof runSchema>;

export const summarySchema = z.object({
  volcano: z.string(),
  enabled: z.boolean(),
  settings: settingsSchema,
  events: num,
  in_families: num,
  families: num,
  templates: num,
  active_templates: num,
  running: num,
  detections_24h: num,
  alarms: num,
  continuous: runSchema.nullish().transform((v) => v ?? null),
});
export type Summary = z.infer<typeof summarySchema>;

const rateSchema = z.object({ recent: num, baseline: num, threshold: num, firing: z.boolean() }).nullish().transform((v) => v ?? null);

const familyBase = {
  id: z.string(),
  volcano: z.string(),
  label: z.string(),
  note: z.string(),
  master: z.string(),
  size: num,
  first: nstr,
  last: nstr,
  mean_cc: nnum,
  magnitude: z.object({ min: num, max: num }).nullish().transform((v) => v ?? null),
  types: z.record(z.string(), num),
  rate: rateSchema,
  created_at: z.string(),
  updated_by: z.string(),
};

export const detectionSchema = z.object({
  id: z.string(),
  run: z.string(),
  template: z.string(),
  volcano: z.string(),
  family_id: nstr,
  time: z.string(),
  cc: num,
  threshold: num,
  mad: num,
  stations: num,
  station_cc: z.record(z.string(), num),
  amplitude_ratio: nnum,
  magnitude_offset: nnum,
  event_id: nstr,
  outcome: z.enum(["created", "merged", "matched", "recorded", "failed", "retracted"]),
});
export type Detection = z.infer<typeof detectionSchema>;

export const listMemberSchema = z.object({ id: z.string(), time: z.string(), magnitude: nnum, amplitude: nnum, type: z.string() });
export const familySummarySchema = z.object({ ...familyBase, members: z.array(listMemberSchema) });
export type FamilySummary = z.infer<typeof familySummarySchema>;

export const familiesSchema = z.object({ volcano: z.string(), start: z.string(), end: z.string(), families: z.array(familySummarySchema), unclustered: num, detections: z.array(detectionSchema) });
export type Families = z.infer<typeof familiesSchema>;

export const channelSchema = z.object({ station: z.string(), sid: z.string(), offset_s: num, samples: z.array(num).optional() });
export const templateSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  label: z.string(),
  source: z.enum(["family", "event"]),
  family_id: nstr,
  event_id: nstr,
  active: z.boolean(),
  ref_time: z.string(),
  duration_s: num,
  rate: num,
  signature: z.string(),
  channels: z.array(channelSchema),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Template = z.infer<typeof templateSchema>;

export const memberSchema = z.object({
  id: z.string(),
  time: z.string(),
  type: z.string(),
  magnitude: nnum,
  amplitude: nnum,
  depth_km: nnum,
  cc_to_master: nnum,
  stations: z.array(z.string()),
});
export type Member = z.infer<typeof memberSchema>;

export const familySchema = z.object({ ...familyBase, members: z.array(memberSchema), templates: z.array(templateSchema), merged_into: nstr, ended_at: nstr });
export type Family = z.infer<typeof familySchema>;

export const waveformsSchema = z.object({
  family: z.string(),
  master: z.string(),
  pre_s: num,
  phase: z.string(),
  band_hz: z.array(num).nullish(),
  stations: z.array(
    z.object({
      station: z.string(),
      sid: z.string(),
      rate: num,
      stack: z.array(num),
      members: z.array(z.object({ event: z.string(), time: nstr, shift_s: num, cc: nnum, peak: nnum, samples: z.array(num) })),
    }),
  ),
});
export type Waveforms = z.infer<typeof waveformsSchema>;

export const matrixSchema = z.object({
  family: z.string(),
  events: z.array(z.object({ id: z.string(), time: z.string(), magnitude: nnum })),
  matrix: z.array(z.array(z.number().nullable())),
  threshold: nnum,
  floor: num,
});
export type Matrix = z.infer<typeof matrixSchema>;

export const rateSeriesSchema = z.object({
  family: z.string(),
  start: z.string(),
  end: z.string(),
  bin: z.string(),
  bin_s: num,
  counts: z.array(num),
  detections: z.array(num),
  points: z.array(z.object({ t: z.string(), kind: z.enum(["member", "detection"]), amplitude: nnum, magnitude: nnum, event: nstr, cc: nnum })),
  alarm: z.object({ window_h: num, factor: num, min_events: num }).nullish().transform((v) => v ?? null),
  stations: z.array(z.string()),
});
export type RateSeries = z.infer<typeof rateSeriesSchema>;

export const retractionSchema = z.object({
  status: z.enum(["running", "done"]),
  at: z.string(),
  by: z.string(),
  below_cc: nnum,
  candidates: num,
  removed: num.default(0),
  gone: num.default(0),
  reviewed: num.default(0),
  shared: num.default(0),
  failed: num.default(0),
  finished_at: nstr,
});
export type Retraction = z.infer<typeof retractionSchema>;
/** The run's last bulk removal of its posted events, when there was one. */
export const retractionOf = (r: Run): Retraction | null => {
  const p = retractionSchema.safeParse(r.stats.retraction);
  return p.success ? p.data : null;
};

export const runDetailSchema = runSchema.extend({ detections: z.array(detectionSchema) });
export type RunDetail = z.infer<typeof runDetailSchema>;

export const traceSchema = z.object({ run: z.string(), template: z.string(), start: z.string(), end: z.string(), t: z.array(z.string()), cc: z.array(z.number().nullable()), threshold: z.array(z.number().nullable()) });
export type Trace = z.infer<typeof traceSchema>;

export const alarmSchema = z.object({ id: z.string(), volcano_id: z.string(), family_id: z.string(), kind: z.string(), level: z.string(), value: num, baseline: num, threshold: num, window_h: num, detail: z.string() });
export type Alarm = z.infer<typeof alarmSchema>;
export const alarmRecordSchema = z.object({ id: z.string(), key: z.string(), volcano_id: z.string(), family_id: z.string(), peak: num, since: z.string(), ended_at: nstr });
