import { z } from "zod";

const str = () => z.string().nullish().transform((v) => v ?? "");
const num = () => z.number().nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => (v ?? []) as z.infer<T>[]);

export const NODE_KINDS = ["station", "post", "office", "repeater", "link", "gateway", "power", "host", "platform"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const CONDITIONS = ["ok", "degraded", "down", "unknown", "planned"] as const;
export type Condition = (typeof CONDITIONS)[number];

/** What a dependency is for. Dependencies of one node that share a group are alternatives: any one of them is enough. */
export const DEPENDENCY_ROLES = ["power", "telemetry", "relay", "uplink", "gateway", "host", "acquisition", "platform"] as const;
export type DependencyRole = (typeof DEPENDENCY_ROLES)[number];

export const nodeSchema = z.object({
  id: z.string(),
  /** The full resource name of the thing in its owning service, when it has one. */
  name: str(),
  kind: z.enum(NODE_KINDS),
  label: z.string(),
  sub: str(),
  site_id: str(),
  station: str(),
  lon: num(),
  lat: num(),
  link_kind: str(),
  /** Stations: the streams and telemetry channels they deliver. */
  channels: list(z.string()),
});
export type TwinNode = z.infer<typeof nodeSchema>;

export const edgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  role: z.enum(DEPENDENCY_ROLES),
  group: z.string(),
});
export type TwinEdge = z.infer<typeof edgeSchema>;

export const graphSchema = z.object({ generated_at: z.string(), nodes: list(nodeSchema), edges: list(edgeSchema) });
export type TwinGraph = z.infer<typeof graphSchema>;

export const metricsSchema = z.object({
  battery_v: num(),
  temperature_c: num(),
  latency_s: num(),
  completeness_pct: num(),
  mass_max_pct: num(),
  rtt_ms: num(),
  loss_pct: num(),
  storage_pct: num(),
  noise_db: num(),
});
export type Metrics = z.infer<typeof metricsSchema>;

export const reportedSchema = z.object({
  agent_version: str(),
  config_version: z.number().nullish().transform((v) => v ?? 0),
  sample_interval_ms: z.number().nullish().transform((v) => v ?? 0),
  channels: list(z.string()),
});
export type Reported = z.infer<typeof reportedSchema>;

export const nodeStateSchema = z.object({
  id: z.string(),
  condition: z.enum(CONDITIONS),
  /** Why the condition is not ok, as codes: battery-low, link-down, upstream-down, stale, drift and so on. */
  reasons: list(z.string()),
  metrics: metricsSchema.nullish().transform((v) => v ?? null),
  reported: reportedSchema.nullish().transform((v) => v ?? null),
  desired: reportedSchema.nullish().transform((v) => v ?? null),
});
export type NodeState = z.infer<typeof nodeStateSchema>;

export const snapshotSchema = z.object({ at: z.string(), live: z.boolean().nullish().transform((v) => v ?? false), nodes: list(nodeStateSchema) });
export type Snapshot = z.infer<typeof snapshotSchema>;

/** One character per step and node: o ok, d degraded, x down, u unknown, p planned. */
export const timelineSchema = z.object({
  from: z.string(),
  to: z.string(),
  step_s: z.number(),
  times: list(z.string()),
  nodes: z.record(z.string(), z.string()),
});
export type Timeline = z.infer<typeof timelineSchema>;

export const CHANGE_SOURCES = ["twin", "registry", "device", "health", "qc", "planner", "fleet"] as const;
export type ChangeSource = (typeof CHANGE_SOURCES)[number];
export const CHANGE_KINDS = ["condition", "config", "firmware", "equipment", "structure", "visit", "incident", "note"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const changeSchema = z.object({
  id: z.string(),
  at: z.string(),
  node_id: str(),
  station: str(),
  source: z.enum(CHANGE_SOURCES),
  kind: z.enum(CHANGE_KINDS),
  summary: z.string(),
  from: str(),
  to: str(),
  actor: str(),
  /** The resource name of the record in its source (a registry event, a Planner task, an incident key). */
  ref: str(),
});
export type Change = z.infer<typeof changeSchema>;
export const changesResponseSchema = z.object({ from: z.string(), to: z.string(), changes: list(changeSchema) });

export const counts = z.object({ ok: z.number(), degraded: z.number(), down: z.number(), unknown: z.number(), total: z.number() });
export const summarySchema = z.object({
  at: z.string(),
  stations: counts,
  links: counts,
  gateways: counts,
  forecast_issues_14d: z.number(),
  open_predictions: z.number(),
});
export type TwinSummary = z.infer<typeof summarySchema>;

export const qualityAreaSchema = z.object({ good: z.number(), fair: z.number(), poor: z.number() });
export const coverageSchema = z.object({
  grid: z.object({ lon0: z.number(), lat0: z.number(), dlon: z.number(), dlat: z.number(), cols: z.number(), rows: z.number() }),
  /** Per cell, row by row from the south-west: 0 none, 1 detection only, 2 location (fair), 3 location (good). */
  before: list(z.number()),
  after: list(z.number()),
  area_km2_before: qualityAreaSchema,
  area_km2_after: qualityAreaSchema,
  radius_km: z.number(),
});
export type Coverage = z.infer<typeof coverageSchema>;

export const eventEffectSchema = z.object({
  id: z.string(),
  name: str(),
  time: z.string(),
  magnitude: num(),
  lon: z.number(),
  lat: z.number(),
  stations_before: z.number(),
  stations_after: z.number(),
  lost_stations: list(z.string()),
  locatable_before: z.boolean(),
  locatable_after: z.boolean(),
  /** picks: from the event's own picks; estimated: stations within detection distance for its magnitude. */
  basis: z.enum(["picks", "estimated"]),
});
export type EventEffect = z.infer<typeof eventEffectSchema>;

export const affectedSchema = z.object({ id: z.string(), effect: z.enum(["down", "degraded"]), path: list(z.string()) });
export type Affected = z.infer<typeof affectedSchema>;

export const impactSummarySchema = z.object({
  stations_total: z.number(),
  stations_lost: z.number(),
  channels_total: z.number(),
  channels_lost: z.number(),
  events_checked: z.number(),
  events_degraded: z.number(),
  events_unlocatable: z.number(),
  locatable_km2_before: z.number(),
  locatable_km2_after: z.number(),
});
export type ImpactSummary = z.infer<typeof impactSummarySchema>;

export const impactSchema = z.object({
  at: z.string(),
  failed: list(z.string()),
  affected: list(affectedSchema),
  stations_lost: list(z.string()),
  stations_degraded: list(z.string()),
  channels_lost: list(z.string()),
  coverage: coverageSchema,
  events: list(eventEffectSchema),
  summary: impactSummarySchema,
});
export type Impact = z.infer<typeof impactSchema>;

export const scenarioSchema = z.object({
  id: z.string(),
  name: str(),
  title: z.string(),
  description: str(),
  failed: list(z.string()),
  summary: impactSummarySchema,
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
});
export type Scenario = z.infer<typeof scenarioSchema>;
export const scenariosResponseSchema = z.object({ scenarios: list(scenarioSchema) });

export const FORECAST_METRICS = ["battery_v", "mass_position", "storage_pct", "loss_pct"] as const;
export type ForecastMetric = (typeof FORECAST_METRICS)[number];

export const pointSchema = z.object({ t: z.string(), v: z.number() });
export const bandPointSchema = z.object({ t: z.string(), v: z.number(), lo: z.number(), hi: z.number() });

export const forecastSchema = z.object({
  id: z.string(),
  node_id: z.string(),
  station: str(),
  metric: z.enum(FORECAST_METRICS),
  /** Mass position component (Z, N, E); empty for the other metrics. */
  component: str(),
  unit: z.string(),
  /** The series the trend is fitted to: nightly minimum voltage, daily maximum of the others. */
  history: list(pointSchema),
  projection: list(bandPointSchema),
  slope_per_day: z.number(),
  direction: z.enum(["falling", "rising"]),
  warning: z.number(),
  fault: z.number(),
  crosses_warning_at: z.string().nullish().transform((v) => v ?? null),
  crosses_fault_at: z.string().nullish().transform((v) => v ?? null),
  /** 0–1: how far the trend can be trusted, from the fit, the length of history and how far ahead the crossing is. */
  confidence: z.number(),
  r2: z.number(),
  method: z.string(),
});
export type Forecast = z.infer<typeof forecastSchema>;
export const forecastsResponseSchema = z.object({ forecasts: list(forecastSchema) });

export const PREDICTION_STATES = ["open", "planned", "dismissed", "closed"] as const;
export type PredictionState = (typeof PREDICTION_STATES)[number];
export const PREDICTION_KINDS = ["battery", "mass_recentre", "storage", "link"] as const;
export type PredictionKind = (typeof PREDICTION_KINDS)[number];

export const SUGGESTED_ACTIONS = ["replace_battery", "recentre_mass", "free_storage", "inspect_link"] as const;
export type SuggestedAction = (typeof SUGGESTED_ACTIONS)[number];

/** The work that answers a prediction; the console words the task in the reader's language. */
export const suggestedTaskSchema = z.object({
  action: z.enum(SUGGESTED_ACTIONS),
  kind: z.string(),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  estimate_hours: z.number(),
});

export const predictionSchema = z.object({
  id: z.string(),
  name: str(),
  forecast_id: str(),
  node_id: z.string(),
  station: str(),
  kind: z.enum(PREDICTION_KINDS),
  severity: z.enum(["fault", "warning"]),
  /** When the condition is expected to cross its limit. */
  crosses_at: z.string(),
  /** Act by: the crossing less the lead time a field visit needs. */
  due: z.string(),
  confidence: z.number(),
  state: z.enum(PREDICTION_STATES),
  dismissed_reason: str(),
  dismissed_by: str(),
  dismissed_at: str(),
  task_id: str(),
  task_name: str(),
  suggested: suggestedTaskSchema,
  created_at: z.string(),
});
export type Prediction = z.infer<typeof predictionSchema>;
export const predictionsResponseSchema = z.object({ predictions: list(predictionSchema) });
