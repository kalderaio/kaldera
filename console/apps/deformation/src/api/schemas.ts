import { z } from "zod";

const num = z.number();
const nums = z.array(z.number());

export const REFERENCE_GLOBAL = "IGS20";

export const stationSchema = z.object({
  name: z.string(),
  code: z.string(),
  role: z.enum(["monitoring", "reference"]),
  lon: num,
  lat: num,
  height_m: num,
  receiver: z.string(),
  antenna: z.string(),
  first_epoch: z.string(),
  last_epoch: z.string().nullable(),
  /** reporting: a solution within 2 days; late: within 7; stopped: older. */
  state: z.enum(["reporting", "late", "stopped"]),
});
export type Station = z.infer<typeof stationSchema>;

export const stationsResponse = z.object({
  volcano: z.object({ id: z.string(), lon: num, lat: num, elevation_m: num }),
  /** Every volcano the service has a network for. */
  volcanoes: z.array(z.string()),
  stations: z.array(stationSchema),
});
export type StationsResponse = z.infer<typeof stationsResponse>;

/** How positions were produced: PRIDE PPP-AR run by the service on each station's daily RINEX. */
export const processingSchema = z.object({
  engine: z.string(),
  engine_version: z.string(),
  /** static: one position per 24-hour session (kinematic may follow). */
  mode: z.enum(["static", "kinematic"]),
  session_hours: num,
  /** Products of the newest solution in the series; older days may be final while the last ones are still rapid. */
  products: z.object({ orbits: z.string(), clocks: z.string(), biases: z.string(), source: z.string() }),
  reference_frame: z.string(),
  processed_at: z.string(),
  /** Synthetic solutions (a platform without real GNSS data, such as a demo). */
  simulated: z.boolean().default(false),
});
export type Processing = z.infer<typeof processingSchema>;

export const REMOVABLE = ["trend", "seasonal", "steps"] as const;
export type Removable = (typeof REMOVABLE)[number];

export const solutionsSchema = z.object({
  name: z.string(),
  station: z.string(),
  reference: z.string(),
  sampling: z.literal("daily"),
  processing: processingSchema,
  /** Parts of the fitted trajectory model taken out of e, n and u. */
  removed: z.array(z.enum(REMOVABLE)),
  /** The fitted trajectory at each epoch, with the same parts removed: drawn over the positions. */
  fitted_e: nums,
  fitted_n: nums,
  fitted_u: nums,
  steps: z.array(z.object({ event_id: z.string(), at: z.string(), e: num, n: num, u: num })),
  t: z.array(z.string()),
  e: nums,
  n: nums,
  u: nums,
  se: nums,
  sn: nums,
  su: nums,
  /** Epochs the service flags as outliers (robust, per component); kept in the series, left out of every fit. */
  outlier: z.array(z.boolean()),
  /** Per epoch: the products used (rapid until the final products arrive and the day is re-processed). */
  product: z.array(z.enum(["final", "rapid"])),
  /** Per epoch: share of ambiguities fixed to integers (0–1), phase residual RMS (mm), satellites used, 30-s epochs used. */
  fix_rate: nums,
  rms_mm: nums,
  satellites: z.array(z.number().int()),
  epochs: z.array(z.number().int()),
});
export type Solutions = z.infer<typeof solutionsSchema>;

export const stepSchema = z.object({ event_id: z.string(), at: z.string(), e: num, n: num, u: num });

export const velocitySchema = z.object({
  name: z.string(),
  station: z.string(),
  ve: num,
  vn: num,
  vu: num,
  se: num,
  sn: num,
  su: num,
  corr_en: num,
  /** Horizontal velocity resolved away from the summit (positive outward) and clockwise around it. */
  radial: num,
  tangential: num,
  n_epochs: z.number().int(),
  coverage: num,
  wrms_e: num,
  wrms_n: num,
  wrms_u: num,
  steps: z.array(stepSchema),
});
export type Velocity = z.infer<typeof velocitySchema>;

export const velocitiesResponse = z.object({
  processing: processingSchema,
  from: z.string(),
  to: z.string(),
  reference: z.string(),
  seasonal: z.boolean(),
  velocities: z.array(velocitySchema),
  skipped: z.array(z.object({ station: z.string(), reason: z.enum(["too_few_epochs", "reference_station", "no_data"]) })),
});
export type VelocitiesResponse = z.infer<typeof velocitiesResponse>;

export const baselineSchema = z.object({
  name: z.string(),
  id: z.string(),
  a: z.string(),
  b: z.string(),
  length_m: num,
  rate: num,
  rate_sigma: num,
  change_mm: num,
  n_epochs: z.number().int(),
});
export type Baseline = z.infer<typeof baselineSchema>;
export const baselinesResponse = z.object({ from: z.string(), to: z.string(), baselines: z.array(baselineSchema) });

export const baselineSeriesSchema = z.object({ name: z.string(), id: z.string(), a: z.string(), b: z.string(), length_m: num, t: z.array(z.string()), dl: nums, sdl: nums });
export type BaselineSeries = z.infer<typeof baselineSeriesSchema>;

export const tiltStationSchema = z.object({
  name: z.string(),
  station: z.string(),
  azimuth_x_deg: num,
  radial_azimuth_deg: num,
  distance_m: num,
  temperature_coefficient: num,
  live: z.object({ x: z.string(), y: z.string() }).nullable(),
});
export type TiltStation = z.infer<typeof tiltStationSchema>;
export const tiltStationsResponse = z.object({ stations: z.array(tiltStationSchema) });

export const tiltSeriesSchema = z.object({
  name: z.string(),
  station: z.string(),
  t: z.array(z.string()),
  x: nums,
  y: nums,
  /** The tilt vector resolved east and north (down-tilt direction), for the hodogram. */
  east: nums,
  north: nums,
  radial: nums,
  tangential: nums,
  temperature: z.array(num.nullable()),
  radial_rate: num,
  radial_rate_sigma: num,
});
export type TiltSeries = z.infer<typeof tiltSeriesSchema>;

const edmPoint = z.object({ site_id: z.string(), name: z.string(), lon: num, lat: num, height_m: num });
export const edmLineSchema = z.object({
  name: z.string(),
  id: z.string(),
  title: z.string(),
  benchmark: edmPoint,
  reflector: edmPoint,
  length_m: num,
  azimuth_deg: num,
  last_measured_at: z.string().nullable(),
  measurements: z.number().int(),
  change_mm: num.nullable(),
  rate_mm_per_day: num.nullable(),
});
export type EdmLine = z.infer<typeof edmLineSchema>;
export const edmLinesResponse = z.object({ from: z.string(), to: z.string(), lines: z.array(edmLineSchema) });

export const edmMeasurementSchema = z.object({
  name: z.string(),
  id: z.string(),
  line_id: z.string(),
  measured_at: z.string(),
  distance_m: num,
  sigma_mm: num,
  temperature_c: num.nullable(),
  pressure_hpa: num.nullable(),
  campaign: z.string(),
  notes: z.string(),
  recorded_by: z.string(),
  /** manual: recorded here; registry: a field reading taken from the registry; simulation: synthetic. */
  source: z.enum(["manual", "registry", "simulation"]).default("manual"),
});
export type EdmMeasurement = z.infer<typeof edmMeasurementSchema>;
export const edmMeasurementsResponse = z.object({ line_id: z.string(), measurements: z.array(edmMeasurementSchema) });

export const EVENT_KINDS = ["antenna_change", "receiver_change", "maintenance", "earthquake", "eruption", "data_gap", "other"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const eventSchema = z.object({
  name: z.string(),
  id: z.string(),
  kind: z.enum(EVENT_KINDS),
  at: z.string(),
  /** Empty: every station. */
  stations: z.array(z.string()),
  title: z.string(),
  notes: z.string(),
  /** Estimate an offset at this epoch in every fit of the stations it concerns. */
  step: z.boolean(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type DeformationEvent = z.infer<typeof eventSchema>;
export const eventsResponse = z.object({ events: z.array(eventSchema) });

export const modelSchema = z.object({
  name: z.string(),
  id: z.string(),
  title: z.string(),
  notes: z.string(),
  kind: z.literal("mogi"),
  /** Method and version of the fit, for the record. */
  method: z.string(),
  engine_version: z.string(),
  from: z.string(),
  to: z.string(),
  reference: z.string(),
  stations: z.array(z.string()),
  depth_min_km: num,
  depth_max_km: num,
  source: z.object({
    lon: num,
    lat: num,
    east_km: num,
    north_km: num,
    depth_km: num,
    dv_m3_per_yr: num,
    sigma: z.object({ east_km: num, north_km: num, depth_km: num, dv_m3_per_yr: num }),
  }),
  fit: z.object({ wrms_mm_yr: num, chi2r: num, variance_reduction: num }),
  observed: z.array(z.object({ station: z.string(), ve: num, vn: num, vu: num, se: num, sn: num, su: num })),
  predicted: z.array(z.object({ station: z.string(), ve: num, vn: num, vu: num })),
  /** Observed minus modelled, mm/yr, and the RMS of the sigma-normalised residuals of the three components. */
  residuals: z.array(z.object({ station: z.string(), ve: num, vn: num, vu: num, normalised: num })),
  preferred: z.boolean(),
  created_by: z.string(),
  created_at: z.string(),
});
export type ModelRun = z.infer<typeof modelSchema>;
export const modelsResponse = z.object({ models: z.array(modelSchema) });

export const STATES = ["inflating", "deflating", "stable", "unknown"] as const;
export type DeformationState = (typeof STATES)[number];

export const changeSchema = z.object({
  kind: z.enum(["state_changed", "rate_up", "rate_down", "event", "station_stopped", "station_late", "model_preferred"]),
  station: z.string().nullable(),
  value: num.nullable(),
  previous: num.nullable(),
  event_id: z.string().nullable(),
  title: z.string().nullable(),
  at: z.string().nullable(),
});
export type Change = z.infer<typeof changeSchema>;

export const summarySchema = z.object({
  from: z.string(),
  to: z.string(),
  reference: z.string(),
  state: z.enum(STATES),
  previous_state: z.enum(STATES),
  radial_rate: num.nullable(),
  radial_sigma: num.nullable(),
  uplift: z.object({ station: z.string(), rate: num, sigma: num }).nullable(),
  extension: z.object({ baseline: z.string(), a: z.string(), b: z.string(), rate: num, sigma: num }).nullable(),
  tilt: z.object({ station: z.string(), rate: num, sigma: num }).nullable(),
  edm: z.object({ line: z.string(), rate_mm_per_day: num }).nullable(),
  stations: z.object({ total: z.number().int(), reporting: z.number().int(), late: z.number().int(), stopped: z.number().int() }),
  latest_epoch: z.string().nullable(),
  changes: z.array(changeSchema),
});
export type Summary = z.infer<typeof summarySchema>;
