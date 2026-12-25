import { z } from "zod";

const num = z.number();
const opt = z.number().nullable();

export const ROI_KINDS = ["dome", "crater", "lava_front", "vent", "fumarole", "other"] as const;
export const METRICS = ["max", "p95", "mean"] as const;
export type RoiKind = (typeof ROI_KINDS)[number];
export type Metric = (typeof METRICS)[number];
/** The whole picture: always measured, cannot be edited. */
export const FRAME_ROI = "frame";

export const sampleSchema = z.object({
  at: z.string(),
  max_c: num,
  mean_c: num,
  p95_c: num,
  baseline_c: opt,
  spread_c: opt,
  z: opt,
  anomalous: z.boolean(),
  frame_sha256: z.string(),
});
export type Sample = z.infer<typeof sampleSchema>;

export const roiSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(ROI_KINDS),
  polygon: z.array(z.tuple([num, num])),
  metric: z.enum(METRICS),
  threshold_c: opt,
  latest: sampleSchema.nullable(),
  spark: z.array(z.tuple([z.string(), num])),
});
export type Roi = z.infer<typeof roiSchema>;

export const frameSchema = z.object({
  sha256: z.string(),
  at: z.string(),
  status: z.enum(["ok", "failed"]),
  source: z.string(),
  t_min: opt,
  t_max: opt,
  error: z.string(),
});
export type Frame = z.infer<typeof frameSchema>;

export const cameraSchema = z.object({
  sid: z.string(),
  station: z.string(),
  sensor: z.string(),
  format: z.string(),
  segment_seconds: num,
  volcano_id: z.string().nullable(),
  label: z.string(),
  enabled: z.boolean(),
  input: z.enum(["auto", "radiometric", "palette"]),
  settings_version: num,
  latest_frame: frameSchema.nullable(),
  rois: z.array(roiSchema),
});
export type Camera = z.infer<typeof cameraSchema>;

export const alarmSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano_id: z.string(),
  kind: z.enum(["roi_threshold", "roi_anomaly", "hotspot"]),
  level: z.enum(["watch", "warning"]),
  value: num,
  threshold: opt,
  at: z.string(),
  camera: z.string().nullable(),
  roi: z.string().nullable(),
  detail: z.string(),
});
export type Alarm = z.infer<typeof alarmSchema>;

export const alarmRecordSchema = z.object({
  id: z.string(),
  key: z.string(),
  volcano_id: z.string(),
  kind: z.string(),
  subject: z.string(),
  peak: num,
  since: z.string(),
  ended_at: z.string().nullable(),
});
export type AlarmRecord = z.infer<typeof alarmRecordSchema>;

export const overviewSchema = z.object({
  volcano_id: z.string(),
  cameras: z.array(cameraSchema),
  hotspots: z.object({
    radius_km: num,
    count_24h: num,
    count_7d: num,
    last_at: z.string().nullable(),
    peak_vrp_24h_mw: opt,
    peak_vrp_7d_mw: opt,
  }),
  insar_datasets: num,
  alarms: z.array(alarmSchema),
});
export type Overview = z.infer<typeof overviewSchema>;

export const seriesSchema = z.object({
  sid: z.string(),
  from: z.string(),
  to: z.string(),
  series: z.array(
    z.object({
      roi: z.string(),
      label: z.string(),
      metric: z.enum(METRICS),
      threshold_c: opt,
      count: num,
      anomalies: num,
      samples: z.array(sampleSchema),
    }),
  ),
});
export type Series = z.infer<typeof seriesSchema>;

export const CONFIDENCES = ["low", "nominal", "high"] as const;
export const tuningSchema = z.object({
  radius_km: num,
  min_confidence: z.enum(CONFIDENCES),
  alarm: z.object({ enabled: z.boolean(), new_within_h: num, warning_vrp_mw: num }),
  baseline_h: num,
  anomaly_z: num,
  min_baseline: num,
  stale_after_min: num,
});
export type Tuning = z.infer<typeof tuningSchema>;

export const volcanoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  lon: num,
  lat: num,
  cameras: num,
  settings_version: num,
  tuning: tuningSchema,
});
export type VolcanoRow = z.infer<typeof volcanoSchema>;

const docSchema = z.record(z.string(), z.unknown()).nullable();
export const settingsEntrySchema = z.object({
  kind: z.string(),
  scope: z.string(),
  version: num,
  doc: docSchema,
  updated_by: z.string().nullable(),
  updated_at: z.string().nullable(),
  note: z.string(),
});
export type SettingsEntry = z.infer<typeof settingsEntrySchema>;
export const cameraSettingsSchema = settingsEntrySchema.extend({
  effective: z.object({
    enabled: z.boolean(),
    input: z.string(),
    palette: z.string(),
    span_c: z.tuple([num, num]).nullable(),
    scale: num,
    offset: num,
  }),
});
export type CameraSettings = z.infer<typeof cameraSettingsSchema>;
export const historySchema = z.object({ versions: z.array(settingsEntrySchema) });

export const hotspotSchema = z.object({
  name: z.string(),
  id: z.string(),
  source: z.string(),
  satellite: z.string(),
  acquired_at: z.string(),
  lat: num,
  lon: num,
  distance_km: num,
  brightness_k: opt,
  frp_mw: opt,
  confidence: z.string(),
  daynight: z.string(),
});
export type Hotspot = z.infer<typeof hotspotSchema>;
export const hotspotsSchema = z.object({
  volcano: z.object({ id: z.string(), display_name: z.string(), lon: num, lat: num, radius_km: num }),
  hotspots: z.array(hotspotSchema),
});
export type Hotspots = z.infer<typeof hotspotsSchema>;

export const overpassSchema = z.object({
  at: z.string(),
  satellite: z.string(),
  source: z.string(),
  pixels: num,
  vrp_mw: opt,
  max_frp_mw: opt,
  max_brightness_k: opt,
});
export type Overpass = z.infer<typeof overpassSchema>;
export const vrpSchema = z.object({
  volcano_id: z.string(),
  from: z.string(),
  to: z.string(),
  overpasses: z.array(overpassSchema),
  daily: z.array(z.object({ day: z.string(), overpasses: num, vrp_max_mw: opt, vrp_mean_mw: opt, energy_j: num })),
});
export type Vrp = z.infer<typeof vrpSchema>;

export const importSchema = z.object({
  id: z.string(),
  origin: z.string(),
  filename: z.string(),
  rows: num,
  matched: num,
  inserted: num,
  duplicates: num,
  rejected: num,
  errors: z.array(z.string()),
  created_by: z.string(),
  created_at: z.string(),
});
export type ImportRow = z.infer<typeof importSchema>;
export const importResultSchema = importSchema.extend({ dry_run: z.boolean(), by_volcano: z.record(z.string(), num) });
export type ImportResult = z.infer<typeof importResultSchema>;
export const importsSchema = z.object({
  imports: z.array(importSchema),
  fetcher: z.object({ enabled: z.boolean(), last: z.record(z.string(), z.unknown()).nullable() }),
});
