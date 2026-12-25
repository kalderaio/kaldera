import { z } from "zod";

export const ALARM_STATES = ["normal", "watch", "warning", "flow"] as const;
export type AlarmState = (typeof ALARM_STATES)[number];
export const POINT_KINDS = ["village", "bridge", "sand_mining", "road", "dam", "other"] as const;
export type PointKind = (typeof POINT_KINDS)[number];
export const DETECTOR_KINDS = ["afm", "seismic", "water_level"] as const;
export type DetectorKind = (typeof DETECTOR_KINDS)[number];
export const DEPOSIT_SOURCES = ["survey", "assessment", "estimate"] as const;
export const REVIEW_STATES = ["pending", "confirmed", "rejected"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const IMPACT_SEVERITIES = ["none", "minor", "moderate", "severe"] as const;
export type ImpactSeverity = (typeof IMPACT_SEVERITIES)[number];
export const IMPACT_KINDS = ["bridge", "road", "sand_mining", "houses", "farmland", "check_dam", "casualties"] as const;
export type ImpactKind = (typeof IMPACT_KINDS)[number];
export const REASON_KINDS = ["rain_1h", "rain_3h", "rain_24h", "event_total", "id_curve", "flow"] as const;
export type ReasonKind = (typeof REASON_KINDS)[number];
export const GAUGE_STATES = ["reporting", "late", "stopped"] as const;
export type GaugeState = (typeof GAUGE_STATES)[number];
export const DETECTOR_STATES = ["quiet", "elevated", "flow", "offline"] as const;
export type DetectorState = (typeof DETECTOR_STATES)[number];

const coord = z.tuple([z.number(), z.number()]);
const when = () => z.string().nullish().transform((v) => v ?? null);
const num = () => z.number().nullish().transform((v) => v ?? null);
const strs = () => z.array(z.string()).nullish().transform((v) => v ?? []);

const pair = z.object({ watch: z.number(), warning: z.number() });
const curve = z.object({ a: z.number(), b: z.number() });
export const thresholdsSchema = z.object({
  rain_1h_mm: pair,
  rain_3h_mm: pair,
  rain_24h_mm: pair,
  event_total_mm: pair,
  /** Intensity-duration: a storm's mean intensity I (mm/h) over its duration D (h) crosses a curve when I ≥ a·D^-b. */
  id_curve: z.object({ watch: curve, warning: curve }),
  /** Flow amplitude at a detector, in counts: watch when above `watch`, flow when above `detection` for min_duration_s. */
  flow: z.object({ watch: z.number(), detection: z.number(), min_duration_s: z.number() }),
});
export type Thresholds = z.infer<typeof thresholdsSchema>;

export const riverSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano_id: z.string(),
  display_name: z.string(),
  sector: z.string(),
  catchment: z.array(coord),
  channel: z.array(coord),
  deposit: z.object({ volume_m3: num(), source: z.enum(DEPOSIT_SOURCES), as_of: when(), note: z.string() }),
  thresholds: thresholdsSchema,
  warning: z.object({ template_id: when(), group_ids: strs(), area: z.string() }),
  created_at: z.string(),
  updated_at: z.string(),
});
export type River = z.infer<typeof riverSchema>;

export const pointSchema = z.object({
  name: z.string(),
  id: z.string(),
  river_id: z.string(),
  display_name: z.string(),
  kind: z.enum(POINT_KINDS),
  distance_km: z.number(),
  lon: z.number(),
  lat: z.number(),
  population: num(),
  note: z.string(),
});
export type DownstreamPoint = z.infer<typeof pointSchema>;

export const gaugeSchema = z.object({
  name: z.string(),
  id: z.string(),
  display_name: z.string(),
  site_id: when(),
  instrument_id: when(),
  station: when(),
  channel: when(),
  lon: z.number(),
  lat: z.number(),
  elevation_m: num(),
  river_ids: z.array(z.string()),
  active: z.boolean(),
});
export type Gauge = z.infer<typeof gaugeSchema>;

export const detectorSchema = z.object({
  name: z.string(),
  id: z.string(),
  display_name: z.string(),
  river_id: z.string(),
  kind: z.enum(DETECTOR_KINDS),
  site_id: when(),
  station: when(),
  channel: when(),
  distance_km: z.number(),
  lon: z.number(),
  lat: z.number(),
  camera: when(),
  cctv_url: when(),
  active: z.boolean(),
});
export type Detector = z.infer<typeof detectorSchema>;

export const reasonSchema = z.object({ kind: z.enum(REASON_KINDS), level: z.enum(ALARM_STATES), value: z.number(), threshold: z.number(), detector_id: when() });
export type Reason = z.infer<typeof reasonSchema>;

export const warningSchema = z.object({ broadcast_id: z.string(), title: z.string(), at: z.string(), by: z.string(), state: z.enum(ALARM_STATES) });
export type WarningRecord = z.infer<typeof warningSchema>;

export const alarmSchema = z.object({
  name: z.string(),
  river_id: z.string(),
  state: z.enum(ALARM_STATES),
  since: z.string(),
  reasons: z.array(reasonSchema),
  acknowledged: z.object({ by: z.string(), at: z.string(), note: z.string() }).nullish().transform((v) => v ?? null),
  warnings: z.array(warningSchema),
  history: z.array(z.object({ state: z.enum(ALARM_STATES), at: z.string() })),
  flow_event_id: when(),
});
export type Alarm = z.infer<typeof alarmSchema>;

const totals = z.object({ intensity_mm_h: z.number(), r1h: z.number(), r3h: z.number(), r24h: z.number(), event_mm: z.number(), event_hours: z.number(), antecedent_7d: z.number(), effective_antecedent: z.number() });
export type RainTotals = z.infer<typeof totals>;

export const gaugeStatusSchema = totals.extend({ gauge_id: z.string(), state: z.enum(GAUGE_STATES), last_at: when(), completeness_24h: z.number() });
export type GaugeStatus = z.infer<typeof gaugeStatusSchema>;

export const detectorStatusSchema = z.object({ detector_id: z.string(), state: z.enum(DETECTOR_STATES), amplitude: num(), last_at: when() });
export type DetectorStatus = z.infer<typeof detectorStatusSchema>;

export const riverStatusSchema = z.object({ river_id: z.string(), rain: totals, levels: z.record(z.string(), z.enum(ALARM_STATES)) });
export type RiverStatus = z.infer<typeof riverStatusSchema>;

export const overviewSchema = z.object({
  volcano_id: z.string(),
  at: z.string(),
  rivers: z.array(riverStatusSchema),
  alarms: z.array(alarmSchema),
  gauges: z.array(gaugeStatusSchema),
  detectors: z.array(detectorStatusSchema),
});
export type Overview = z.infer<typeof overviewSchema>;

const gap = z.object({ from: z.string(), to: z.string() });
export type Gap = z.infer<typeof gap>;

export const rainSeriesSchema = z.object({
  from: z.string(),
  to: z.string(),
  step_s: z.number(),
  /** Rain in each step, in mm; null where no gauge reported. */
  values: z.array(z.number().nullable()),
  gaps: z.array(gap),
  completeness: z.number(),
});
export type RainSeries = z.infer<typeof rainSeriesSchema>;

export const rainEventSchema = z.object({ start: z.string(), end: z.string(), total_mm: z.number(), duration_h: z.number(), mean_mm_h: z.number(), peak_mm_h: z.number(), ongoing: z.boolean() });
export type RainEvent = z.infer<typeof rainEventSchema>;

export const rainHistorySchema = z.object({
  days: z.array(z.object({ day: z.string(), mm: z.number().nullable(), effective_mm: z.number() })),
  events: z.array(rainEventSchema),
});
export type RainHistory = z.infer<typeof rainHistorySchema>;

export const flowSeriesSchema = z.object({ detector_id: z.string(), from: z.string(), to: z.string(), step_s: z.number(), unit: z.string(), values: z.array(z.number().nullable()), gaps: z.array(gap) });
export type FlowSeries = z.infer<typeof flowSeriesSchema>;

export const flowEventSchema = z.object({
  name: z.string(),
  id: z.string(),
  river_id: z.string(),
  detected_at: z.string(),
  status: z.enum(REVIEW_STATES),
  stations: z.array(z.object({ detector_id: z.string(), onset: z.string(), peak_at: z.string(), peak: z.number(), duration_s: z.number() })),
  /** Front speed between the first and last station that saw the flow, m/s; null with one station. */
  front_speed_ms: num(),
  arrivals: z.array(z.object({ point_id: z.string(), eta: z.string(), passed: z.boolean() })),
  review: z.object({ by: z.string(), at: z.string(), note: z.string() }).nullish().transform((v) => v ?? null),
  lahar_id: when(),
});
export type FlowEvent = z.infer<typeof flowEventSchema>;

export const laharSchema = z.object({
  name: z.string(),
  id: z.string(),
  river_id: z.string(),
  started_at: z.string(),
  ended_at: when(),
  season: z.string(),
  flow_event_id: when(),
  rain: z.object({ event_mm: num(), peak_mm_h: num(), antecedent_7d_mm: num() }),
  detected_at: when(),
  furthest_km: num(),
  volume_m3: num(),
  warnings: z.array(z.object({ at: z.string(), summary: z.string(), broadcast_id: when() })),
  impact: z.object({ severity: z.enum(IMPACT_SEVERITIES), kinds: z.array(z.enum(IMPACT_KINDS)), summary: z.string() }),
  camera: when(),
  notes: z.string(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Lahar = z.infer<typeof laharSchema>;

export const riversResponse = z.object({ rivers: z.array(riverSchema) });
export const pointsResponse = z.object({ points: z.array(pointSchema) });
export const gaugesResponse = z.object({ gauges: z.array(gaugeSchema) });
export const detectorsResponse = z.object({ detectors: z.array(detectorSchema) });
export const flowEventsResponse = z.object({ events: z.array(flowEventSchema) });
export const laharsResponse = z.object({ lahars: z.array(laharSchema), seasons: z.array(z.string()), season_start_month: z.number() });
export const alarmsResponse = z.object({ alarms: z.array(alarmSchema) });

export const SEVERITY: Record<AlarmState, number> = { normal: 0, watch: 1, warning: 2, flow: 3 };
