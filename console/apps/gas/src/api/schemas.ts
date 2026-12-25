import { z } from "zod";

const n = z.number();
const nn = z.number().nullable();
const time = z.string();

export const QUALITIES = ["good", "fair", "poor"] as const;
export const quality = z.enum(QUALITIES);
export type Quality = z.infer<typeof quality>;
export const SPEED_SOURCES = ["correlation", "dual_beam", "anemometer", "wind_model", "manual"] as const;
export const ORIGINS = ["instrument", "import", "manual", "sample"] as const;
export const origin = z.enum(ORIGINS);

const review = z.object({ quality, note: z.string(), by: z.string(), at: time }).nullable();

export const geometrySchema = z.object({ plane_bearing_deg: n, cone_deg: n, min_angle_deg: n, max_angle_deg: n, step_deg: n });
export type Geometry = z.infer<typeof geometrySchema>;

export const INSTRUMENT_KINDS = ["scanning_doas", "mobile_doas", "multigas"] as const;
export const instrumentSchema = z.object({
  name: z.string(), id: z.string(), volcano_id: z.string(), display_name: z.string(), kind: z.enum(INSTRUMENT_KINDS), lon: n, lat: n,
  elevation_m: nn, station: z.string().nullable(), scan: geometrySchema.nullable(), active: z.boolean(), notes: z.string(), origin,
});
export type Instrument = z.infer<typeof instrumentSchema>;

export const scanSchema = z.object({
  name: z.string(), id: z.string(), instrument_id: z.string(), volcano_id: z.string(), started_at: time, duration_s: n,
  plume_height_m: n, plume_speed_ms: n, plume_direction_deg: n, speed_source: z.string(), flux_kg_s: n, flux_t_d: n, flux_err_t_d: n,
  peak_column_ppmm: nn, plume_centre_deg: nn, plume_width_deg: nn, completeness: n, auto_quality: quality, quality, review, has_profile: z.boolean(), origin,
});
export type Scan = z.infer<typeof scanSchema>;
export const profileSchema = z.object({ id: z.string(), angles: z.array(n), columns: z.array(n), column_err: z.array(n).nullable() });
export type Profile = z.infer<typeof profileSchema>;
export const scanDetailSchema = z.object({ scan: scanSchema, profile: profileSchema.nullable(), geometry: geometrySchema.nullable() });
export type ScanDetail = z.infer<typeof scanDetailSchema>;

export const dailySchema = z.object({ day: z.string(), mean_t_d: nn, err_t_d: nn, min_t_d: nn, max_t_d: nn, scans: n, used: n, traverse_t_d: nn });
export type DailyFlux = z.infer<typeof dailySchema>;

export const traversePoint = z.object({ lon: n, lat: n, column_ppmm: n });
export const traverseSchema = z.object({
  name: z.string(), id: z.string(), volcano_id: z.string(), instrument_id: z.string().nullable(), started_at: time, ended_at: time,
  plume_speed_ms: n, plume_direction_deg: n, speed_source: z.string(), points: z.array(traversePoint).nullable(), length_km: n, flux_t_d: n, flux_err_t_d: n,
  notes: z.string(), origin, created_by: z.string(),
});
export type Traverse = z.infer<typeof traverseSchema>;

export const FLAGS = ["sensor_drift", "calibration", "power", "wind", "maintenance", "low_so2", "low_fit"] as const;
export const readingSchema = z.object({
  name: z.string(), id: z.string(), instrument_id: z.string(), volcano_id: z.string(), at: time, window_s: n, so2_peak_ppm: n,
  co2_so2: nn, h2s_so2: nn, h2o_so2: nn, r2_co2: nn, r2_h2s: nn, r2_h2o: nn, flags: z.array(z.string()), auto_quality: quality, quality, review, origin,
});
export type Reading = z.infer<typeof readingSchema>;

export const fumaroleSchema = z.object({ name: z.string(), id: z.string(), volcano_id: z.string(), display_name: z.string(), field: z.string(), lon: n, lat: n, notes: z.string(), origin });
export type Fumarole = z.infer<typeof fumaroleSchema>;

export const campaignSchema = z.object({
  name: z.string(), id: z.string(), volcano_id: z.string(), title: z.string(), started_on: z.string(), ended_on: z.string().nullable(), team: z.array(z.string()),
  notes: z.string(), origin, created_by: z.string(),
  stats: z.object({ samples: n, analysed: n, pending: n, max_temperature_c: nn }),
});
export type Campaign = z.infer<typeof campaignSchema>;

export const SAMPLE_STATES = ["collected", "in_transit", "at_lab", "analysed", "discarded"] as const;
export type SampleState = (typeof SAMPLE_STATES)[number];
export const SAMPLE_METHODS = ["giggenbach", "direct", "condensate", "alkaline_trap", "multigas"] as const;
export const SPECIES = ["H2O", "CO2", "SO2", "H2S", "HCl", "HF", "N2", "H2", "CH4", "CO", "O2", "Ar", "He", "NH3", "COS"] as const;
export const custodySchema = z.object({ at: time, action: z.string(), holder: z.string(), note: z.string(), by: z.string() });
export const resultsSchema = z.object({
  lab: z.string(), analysed_on: z.string(), analyst: z.string(), mol_pct: z.record(z.string(), n), total: n, notes: z.string(), entered_by: z.string(), entered_at: time,
});
export const sampleSchema = z.object({
  name: z.string(), id: z.string(), campaign_id: z.string(), fumarole_id: z.string(), code: z.string(), collected_at: time, collected_by: z.string(),
  temperature_c: nn, method: z.enum(SAMPLE_METHODS), status: z.enum(SAMPLE_STATES), holder: z.string(), custody: z.array(custodySchema),
  results: resultsSchema.nullable(), ratios: z.record(z.string(), n), notes: z.string(), origin,
});
export type Sample = z.infer<typeof sampleSchema>;

export const thresholdsSchema = z.object({
  name: z.string(), volcano_id: z.string(), flux_watch_t_d: n, flux_warning_t_d: n, flux_window_h: n, ratio_window_h: n, baseline_days: n,
  co2_so2_jump: n, co2_so2_warning: nn, h2s_so2_jump: nn, min_good_scans: n, updated_by: z.string(), updated_at: z.string().nullable(), defaults_in_use: z.boolean(),
});
export type Thresholds = z.infer<typeof thresholdsSchema>;

export const ALARM_KINDS = ["so2_flux", "co2_so2", "h2s_so2"] as const;
export const alarmSchema = z.object({
  name: z.string(), id: z.string(), volcano_id: z.string(), kind: z.enum(ALARM_KINDS), level: z.enum(["watch", "warning"]), value: n, threshold: n,
  baseline: nn, unit: z.string(), since: time, detail: z.string(),
});
export type Alarm = z.infer<typeof alarmSchema>;
export const alarmRecordSchema = z.object({ id: z.string(), key: z.string(), volcano_id: z.string(), kind: z.string(), level: z.string(), peak: n, since: time, ended_at: z.string().nullable() });

export const instrumentStateSchema = z.object({
  instrument_id: z.string(), kind: z.string(), state: z.enum(["ok", "stale", "offline", "inactive", "field", "night"]), last_at: z.string().nullable(),
  scan: scanSchema.optional(), reading: readingSchema.optional(),
});
export type InstrumentState = z.infer<typeof instrumentStateSchema>;
export const overviewSchema = z.object({
  volcano_id: z.string(), at: time,
  plume: z.object({ at: time, direction_deg: n, speed_ms: n, height_m: n, flux_t_d: n, flux_err_t_d: n, scan_id: z.string() }).nullable(),
  instruments: z.array(instrumentStateSchema), today: dailySchema, yesterday: dailySchema, alarms: z.array(alarmSchema), thresholds: thresholdsSchema, samples_pending: n,
});
export type Overview = z.infer<typeof overviewSchema>;

const part = z.object({
  state: z.enum(["ok", "not_configured", "unavailable"]), error: z.string().optional(), station: z.string().optional(), unit: z.string().optional(),
  values: z.array(nn).optional(), types: z.array(z.string()).optional(), counts: z.record(z.string(), z.array(n)).optional(),
});
export type Part = z.infer<typeof part>;
const ratioDay = z.object({ day: z.string(), median: nn, min: nn, max: nn, n });
export type RatioDay = z.infer<typeof ratioDay>;
export const trendsSchema = z.object({
  volcano_id: z.string(), days: z.array(z.string()), flux: z.array(dailySchema),
  ratios: z.object({ co2_so2: z.array(ratioDay), h2s_so2: z.array(ratioDay), h2o_so2: z.array(ratioDay) }),
  seismicity: part, rsam: part, tilt: part,
  markers: z.array(z.object({ at: time, kind: z.enum(["activity_level", "gas_alarm", "campaign"]), label: z.string(), level: z.string().optional() })),
});
export type Trends = z.infer<typeof trendsSchema>;

export const importResultSchema = z.object({
  kind: z.string(), dry_run: z.boolean(), rows: n, valid: n, written: n, errors: z.array(z.object({ line: n, message: z.string() })),
  columns: z.array(z.string()), unknown_columns: z.array(z.string()), preview: z.array(z.record(z.string(), z.unknown())),
});
export type ImportResult = z.infer<typeof importResultSchema>;
