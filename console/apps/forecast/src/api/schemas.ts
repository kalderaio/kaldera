import { z } from "zod";

const num = z.number();
const nnum = z.number().nullish().transform((v) => v ?? null);
const nstr = z.string().nullish().transform((v) => v ?? null);
const strs = z.array(z.string()).nullish().transform((v) => v ?? []);
const nums = z.array(num).nullish().transform((v) => v ?? []);
const nnums = z.array(z.number().nullable()).nullish().transform((v) => v ?? []);

// Forecast service

export const noiseSchema = z.object({
  enabled: z.boolean(),
  pairs: strs,
  channel: z.string(),
  band_hz: z.tuple([num, num]),
  max_lag_s: num,
  coda_s: z.tuple([num, num]),
  stack_days: num,
  reference_days: num,
  max_stretch: num,
  lookback_days: num,
  signature: z.string().optional(),
  sample_rate_hz: num.optional(),
});
export type Noise = z.infer<typeof noiseSchema>;

export const pairSchema = z.object({
  pair: z.string(),
  kind: z.enum(["cross", "auto"]),
  days: num,
  first_day: nstr,
  last_day: nstr,
  latest: z.object({ day: z.string(), dvv: num, cc: num, err: num }).nullish().transform((v) => v ?? null),
});
export type Pair = z.infer<typeof pairSchema>;

export const volcanoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  noise: noiseSchema,
  pairs: z.array(pairSchema).nullish().transform((v) => v ?? []),
  fits: num,
  last_pass: z.object({ days: num, empty: num, seconds: num }).nullish().transform((v) => v ?? null),
});
export type Volcano = z.infer<typeof volcanoSchema>;

/** A volcano as the events catalogue lists it. */
export type Place = { id: string; display_name: string };
export const eventVolcanoesSchema = z.object({
  volcanoes: z
    .array(z.object({ id: z.string(), display_name: z.string().nullish() }).transform((v): Place => ({ id: v.id, display_name: v.display_name || v.id })))
    .nullish()
    .transform((v) => v ?? []),
});

export const FFM_KINDS = ["event_rate", "rsam", "dr", "tilt_rate"] as const;
export type FfmKind = (typeof FFM_KINDS)[number];
export const METHODS = ["linear", "mle"] as const;
export type Method = (typeof METHODS)[number];

export const inputsSchema = z.object({
  kinds: z.array(z.object({ kind: z.string(), unit: z.string(), counts: z.boolean(), station: z.enum(["required", "optional", "none"]) })),
  methods: z.array(z.string()),
});
export type FfmInputs = z.infer<typeof inputsSchema>;

export const ffmInputSchema = z.object({ kind: z.string(), station: z.string().optional(), types: z.array(z.string()).optional() });
export type FfmInput = z.infer<typeof ffmInputSchema>;

export const fitSchema = z.object({
  method: z.string(),
  ok: z.boolean(),
  reason: z.string().nullish().transform((v) => v ?? ""),
  tf: nstr,
  lo: nstr,
  hi: nstr,
  tf_h: nnum,
  lo_h: nnum,
  hi_h: nnum,
  p: nnum,
  k: nnum,
  slope: nnum,
  intercept: nnum,
  r2: nnum,
  loglik: nnum,
  n: z.number().nullish().transform((v) => v ?? 0),
});
export type Fit = z.infer<typeof fitSchema>;

export const hindcastSchema = z.object({ cut: nstr, tf: nstr, lo: nstr, hi: nstr });
export type Hindcast = z.infer<typeof hindcastSchema>;

export const skillSchema = z.object({
  reference: z.string().nullish().transform((v) => v ?? "final"),
  coverage: nnum,
  median_error_h: nnum,
  spread_h: nnum,
  first_hit_lead_h: nnum,
  hindcasts: z.array(hindcastSchema).nullish().transform((v) => v ?? []),
});
export type Skill = z.infer<typeof skillSchema>;

const seriesT = z.object({ t: z.array(z.string()), inverse: nnums });

export const resultSchema = z.object({
  label: z.string(),
  reference_time: z.string().optional(),
  fit_from: z.string().optional(),
  unit: z.string().nullish().transform((v) => v ?? ""),
  counts: z.boolean().optional(),
  bins: z.object({ t: z.array(z.string()), rate: nnums, inverse: nnums }).optional(),
  fits: z.record(z.string(), fitSchema).nullish().transform((v) => v ?? {}),
  curves: z.record(z.string(), seriesT).nullish().transform((v) => v ?? {}),
  skill: z.record(z.string(), skillSchema).nullish().transform((v) => v ?? {}),
  observed_tf: nstr,
  warnings: strs,
  computed_at: z.string().optional(),
});
export type Result = z.infer<typeof resultSchema>;

export const fitParamsSchema = z
  .object({ start: z.string(), end: z.string(), bin_h: num, methods: z.array(z.string()), p: nnum, fit_start: nstr, observed_tf: nstr })
  .partial()
  .passthrough();

export const previewSchema = z.object({ volcano: z.string(), input: ffmInputSchema, params: fitParamsSchema, result: resultSchema });
export type Preview = z.infer<typeof previewSchema>;

export const storedFitSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano: z.string(),
  label: z.string(),
  input: ffmInputSchema,
  params: fitParamsSchema,
  result: resultSchema,
  note: z.string().nullish().transform((v) => v ?? ""),
  created_by: z.string(),
  created_at: z.string(),
});
export type StoredFit = z.infer<typeof storedFitSchema>;

export const dvvSeriesSchema = z.object({
  volcano: z.string(),
  pair: nstr,
  stack_days: num,
  t: z.array(z.string()),
  dvv: nums,
  cc: nums,
  err: nums,
  pairs: z.array(z.object({ pair: z.string(), t: z.array(z.string()), dvv: nums, cc: nums, err: nums })).nullish().transform((v) => v ?? []),
});
export type DvvSeries = z.infer<typeof dvvSeriesSchema>;

export const ccfSchema = z.object({
  volcano: z.string(),
  pair: z.string(),
  lags_s: nums,
  coda_s: nums,
  days: strs,
  windows: nums,
  matrix: z.array(z.array(num).nullable()),
});
export type Ccf = z.infer<typeof ccfSchema>;

export const pairsSchema = z.object({ volcano: z.string(), noise: noiseSchema, pairs: z.array(pairSchema) });

// Alarm system criteria

export const CRITERIA_KINDS = ["event_rate", "rsam", "dr", "so2_flux", "tilt", "family_rate", "dvv"] as const;
export const MEASURES = ["count", "mean", "max", "min", "last", "rate", "ratio"] as const;
export type Measure = (typeof MEASURES)[number];
export const OPS = [">", ">=", "<", "<="] as const;
export type Op = (typeof OPS)[number];
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const MATCHES = ["all", "any", "at_least"] as const;
export type Match = (typeof MATCHES)[number];
export const DR_WAVES = ["surface", "body"] as const;
export type DrWave = (typeof DR_WAVES)[number];

export const criteriaInputSchema = z.object({
  kind: z.string(),
  station: z.string().optional(),
  types: z.array(z.string()).optional(),
  family: z.string().optional(),
  pair: z.string().optional(),
  wave: z.enum(DR_WAVES).optional(),
});
export type CriteriaInput = z.infer<typeof criteriaInputSchema>;

export const conditionSchema = z.object({
  input: criteriaInputSchema,
  measure: z.enum(MEASURES),
  window_h: num,
  baseline_h: num.optional(),
  op: z.enum(OPS),
  value: num,
});
export type Condition = z.infer<typeof conditionSchema>;

export const criterionSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  description: z.string().nullish().transform((v) => v ?? ""),
  enabled: z.boolean().nullish().transform((v) => v ?? false),
  severity: z.enum(SEVERITIES).nullish().transform((v) => v ?? "high"),
  match: z.enum(MATCHES).nullish().transform((v) => v ?? "all"),
  at_least: num.optional(),
  hold_h: z.number().nullish().transform((v) => v ?? 0),
  conditions: z.array(conditionSchema),
});
export type Criterion = z.infer<typeof criterionSchema>;

export const criteriaDocSchema = z.object({ rules: z.array(criterionSchema).nullish().transform((v) => v ?? []) });
export type CriteriaDoc = z.infer<typeof criteriaDocSchema>;

export const criteriaEntrySchema = z.object({
  scope: z.string(),
  version: num,
  doc: criteriaDocSchema.nullable(),
  updated_by: z.string().nullish().transform((v) => v ?? ""),
  updated_at: z.string().nullish().transform((v) => v ?? ""),
  note: z.string().nullish().transform((v) => v ?? ""),
});
export type CriteriaEntry = z.infer<typeof criteriaEntrySchema>;

export const criteriaInputsSchema = z.object({
  kinds: z.array(
    z.object({
      kind: z.string(),
      unit: z.string(),
      source: z.string(),
      station: z.enum(["required", "optional", "none"]),
      count: z.boolean(),
      bin_s: z.number().nullish().transform((v) => v ?? 0),
      waves: z.array(z.enum(DR_WAVES)).nullish().transform((v) => v ?? []),
    }),
  ),
  stations: strs,
  tilt_stations: strs,
  pairs: strs,
  event_types: strs,
  families: strs,
  sources: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
});
export type CriteriaInputs = z.infer<typeof criteriaInputsSchema>;

export const conditionStateSchema = z.object({ value: nnum, met: z.boolean(), no_data: z.boolean().nullish().transform((v) => !!v), error: z.string().nullish().transform((v) => v ?? "") });
export type ConditionState = z.infer<typeof conditionStateSchema>;

export const ruleStateSchema = z.object({
  volcano: z.string(),
  rule: criterionSchema,
  firing: z.boolean(),
  incomplete: z.boolean().nullish().transform((v) => !!v),
  at: z.string(),
  last_fired_at: nstr,
  conditions: z.array(conditionStateSchema).nullish().transform((v) => v ?? []),
});
export type RuleState = z.infer<typeof ruleStateSchema>;

export const criteriaStateSchema = z.object({ at: z.string(), rules: z.array(ruleStateSchema).nullish().transform((v) => v ?? []) });

export const criteriaSeriesSchema = z.object({ t: strs, v: nums, unit: z.string().nullish().transform((v) => v ?? ""), bin_s: z.number().nullish().transform((v) => v ?? 0) });
export type CriteriaSeries = z.infer<typeof criteriaSeriesSchema>;

export const backtestSchema = z.object({
  volcano: z.string(),
  start: z.string(),
  end: z.string(),
  step_s: num,
  times: strs,
  fired: z.array(z.boolean()).nullish().transform((v) => v ?? []),
  episodes: z.array(z.object({ start: z.string(), end: nstr, steps: num, peak: num })).nullish().transform((v) => v ?? []),
  conditions: z.array(
    z.object({
      values: nnums,
      met: z.array(z.boolean()).nullish().transform((v) => v ?? []),
      series: criteriaSeriesSchema.nullish().transform((v) => v ?? { t: [], v: [], unit: "", bin_s: 0 }),
      error: z.string().nullish().transform((v) => v ?? ""),
    }),
  ),
  summary: z.object({ episodes: num, hours_firing: num, first_fired_at: nstr, last_fired_at: nstr }),
});
export type Backtest = z.infer<typeof backtestSchema>;

// Context products

export const seismicitySchema = z.object({
  bin: z.string().optional(),
  bins: strs,
  types: strs,
  counts: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}),
  total: z.object({ counts: nums }).partial().nullish().transform((v) => ({ counts: v?.counts ?? [] })),
});
export type Seismicity = z.infer<typeof seismicitySchema>;

export const tiltStationsSchema = z.object({ stations: z.array(z.object({ station: z.string() }).passthrough()) });
export const tiltSeriesSchema = z.object({ station: z.string(), t: strs, radial: nnums, radial_rate: nnum });
export type TiltSeries = z.infer<typeof tiltSeriesSchema>;
