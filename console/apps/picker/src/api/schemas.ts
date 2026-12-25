/** The catalogue's documents: events with their picks, amplitudes and origin. */
import { z } from "zod";

export const pickSchema = z.object({
  id: z.string().nullish().transform((v) => v ?? ""),
  sid: z.string(),
  phase: z.string(),
  time: z.string(),
  uncertainty_s: z.number().nullish(),
  /** A machine-learning picker's probability for the pick, when the service provides it. */
  probability: z.number().nullish(),
  polarity: z.string().nullish().transform((v) => v ?? ""),
  onset: z.string().nullish().transform((v) => v ?? ""),
  mode: z.string().nullish().transform((v) => v ?? ""),
  author: z.string().nullish().transform((v) => v ?? ""),
  method: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string().nullish().transform((v) => v ?? ""),
  /** The event whose preferred origin uses the pick, or "". */
  used_by: z.string().nullish().transform((v) => v ?? ""),
  /** Only from GET /v1/picks: the events that reference it. */
  event_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
});

export type Pick = z.infer<typeof pickSchema>;

export const amplitudeSchema = z.object({
  sid: z.string(),
  type: z.string(),
  value: z.number(),
  unit: z.string(),
  begin: z.string(),
  end: z.string(),
  period_s: z.number().nullish(),
  snr: z.number().nullish(),
  method: z.string().nullish().transform((v) => v ?? ""),
  evaluation_mode: z.string().nullish().transform((v) => v ?? "automatic"),
  magnitude_type: z.string().nullish().transform((v) => v ?? ""),
  station_magnitude: z.number().nullish().transform((v) => v ?? null),
  excluded: z.boolean().nullish().transform((v) => v ?? false),
  author: z.string().nullish().transform((v) => v ?? ""),
  origin_id: z.string().nullish().transform((v) => v ?? ""),
});

export type Amplitude = z.infer<typeof amplitudeSchema>;

export const num = z.number().nullish().transform((v) => v ?? null);

/** One pick's part in a location. */
export const arrivalSchema = z.object({
  pick_id: z.string().nullish().transform((v) => v ?? ""),
  sid: z.string(),
  phase: z.string(),
  residual_s: num,
  distance_km: num,
  azimuth_deg: num,
  weight: num,
});

export type Arrival = z.infer<typeof arrivalSchema>;

/** An origin (hypocentre): depth in km below sea level (negative above it). */
export const originSchema = z.object({
  id: z.string().nullish().transform((v) => v ?? ""),
  /** manual, relocated, absolute, homogeneous or other; "" from older documents. */
  kind: z.string().nullish().transform((v) => v ?? ""),
  preferred: z.boolean().nullish().transform((v) => v ?? false),
  /** The event version the origin was computed for. */
  based_on_version: z.number().nullish().transform((v) => v ?? null),
  time: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  depth_km: z.number(),
  depth_type: z.string().nullish().transform((v) => v ?? ""),
  semi_major_km: num,
  semi_minor_km: num,
  azimuth_deg: num,
  depth_uncertainty_km: num,
  time_uncertainty_s: num,
  rms_s: num,
  azimuthal_gap_deg: num,
  used_phase_count: num,
  used_station_count: num,
  min_distance_km: num,
  method: z.string().nullish().transform((v) => v ?? ""),
  earth_model: z.string().nullish().transform((v) => v ?? ""),
  evaluation_mode: z.string().nullish().transform((v) => v ?? ""),
  evaluation_status: z.string().nullish().transform((v) => v ?? ""),
  author: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string().nullish(),
  /** On an analyst's origin: the model, fixed depth and pick weights it was located with. */
  options: z.object({ model: z.string().nullish(), depth_km: num, weights: z.array(z.object({ sid: z.string(), phase: z.string(), weight: z.number() })).nullish() }).nullish().transform((v) => v ?? null),
  arrivals: z.array(arrivalSchema).nullish().transform((v) => v ?? []),
});

export type Origin = z.infer<typeof originSchema>;

/** The classifier's suggested type: never the event's type until an analyst accepts it. */
export const classificationSchema = z.object({
  suggested_type: z.string(),
  confidence: z.number(),
  probabilities: z.record(z.string(), z.number()).nullish().transform((v) => v ?? {}),
  signal_class: z.string().nullish().transform((v) => v ?? ""),
  features: z.record(z.string(), z.number()).nullish().transform((v) => v ?? {}),
  method: z.string(),
  model: z.string().nullish().transform((v) => v ?? ""),
  based_on_version: z.number().nullish(),
  at: z.string().nullish(),
});

export type Classification = z.infer<typeof classificationSchema>;

export const magnitudeEntrySchema = z.object({
  type: z.string(),
  value: z.number(),
  method: z.string().nullish().transform((v) => v ?? ""),
  station_count: z.number().nullish().transform((v) => v ?? 0),
  uncertainty: num,
  evaluation_mode: z.string().nullish().transform((v) => v ?? "automatic"),
  /** The origin it was computed on. */
  origin_id: z.string().nullish().transform((v) => v ?? ""),
});

export type MagnitudeEntry = z.infer<typeof magnitudeEntrySchema>;

const planeSchema = z.object({ strike: z.number(), dip: z.number(), rake: z.number() });
const axisSchema = z.object({ trend: z.number(), plunge: z.number() });

/** An analyst's focal mechanism from P first motions, saved with the event. */
export const focalMechanismSchema = z.object({
  nodal_plane_1: planeSchema,
  nodal_plane_2: planeSchema,
  preferred_plane: z.number().nullish().transform((v) => v ?? 0),
  p_axis: axisSchema.nullish().transform((v) => v ?? null),
  t_axis: axisSchema.nullish().transform((v) => v ?? null),
  station_polarity_count: z.number(),
  misfit: z.number(),
  station_distribution_ratio: num,
  azimuthal_gap_deg: num,
  plane_uncertainty_deg: num,
  quality: z.string().nullish().transform((v) => v ?? ""),
  method: z.string(),
  origin_method: z.string().nullish().transform((v) => v ?? ""),
  author: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string().nullish().transform((v) => v ?? ""),
});

export type FocalMechanismRecord = z.infer<typeof focalMechanismSchema>;

const mtAxisSchema = z.object({ trend: z.number(), plunge: z.number(), length: z.number().nullish().transform((v) => v ?? 0) });

/** A moment tensor: r up, t south, p east (GCMT), each component times `scale` in N·m; fractions signed. */
export const momentTensorSchema = z.object({
  id: z.string(),
  origin_id: z.string().nullish().transform((v) => v ?? ""),
  tensor: z.object({ mrr: z.number(), mtt: z.number(), mpp: z.number(), mrt: z.number(), mrp: z.number(), mtp: z.number() }),
  scale: z.number().nullish().transform((v) => v ?? 1),
  units: z.string().nullish().transform((v) => v ?? "N·m"),
  scalar_moment_nm: z.number(),
  mw: z.number(),
  double_couple: z.number(),
  clvd: z.number(),
  iso: z.number(),
  nodal_plane_1: planeSchema,
  nodal_plane_2: planeSchema,
  p_axis: mtAxisSchema.nullish().transform((v) => v ?? null),
  t_axis: mtAxisSchema.nullish().transform((v) => v ?? null),
  n_axis: mtAxisSchema.nullish().transform((v) => v ?? null),
  variance_reduction: num,
  misfit: num,
  stations: z
    .array(
      z.object({
        sid: z.string(),
        components: z.string().nullish().transform((v) => v ?? ""),
        variance_reduction: num,
        distance_km: num,
        azimuth_deg: num,
        time_shift_s: num,
        weight: num,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  band_hz: z.array(z.number()).nullish().transform((v) => v ?? []),
  greens_function_model: z.string().nullish().transform((v) => v ?? ""),
  inversion_type: z.string().nullish().transform((v) => v ?? ""),
  source_time_function: z.object({ type: z.string(), duration_s: num, rise_time_s: num }).nullish().transform((v) => v ?? null),
  uncertainty: z
    .object({ mw: num, components: z.array(z.number()).nullish().transform((v) => v ?? null), dc: num })
    .nullish()
    .transform((v) => v ?? null),
  run_id: z.string().nullish().transform((v) => v ?? ""),
  method: z.string().nullish().transform((v) => v ?? ""),
  evaluation_mode: z.string().nullish().transform((v) => v ?? ""),
  evaluation_status: z.string().nullish().transform((v) => v ?? ""),
  author: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string().nullish().transform((v) => v ?? ""),
});

export type MomentTensor = z.infer<typeof momentTensorSchema>;

/** Where an imported event came from: another agency's catalogue. */
export const eventSourceSchema = z.object({
  agency: z.string(),
  public_id: z.string(),
  author: z.string().nullish().transform((v) => v ?? ""),
  quakeml_type: z.string().nullish().transform((v) => v ?? ""),
  uri: z.string().nullish().transform((v) => v ?? ""),
  imported_at: z.string().nullish().transform((v) => v ?? ""),
  imported_by: z.string().nullish().transform((v) => v ?? ""),
});

export type EventSource = z.infer<typeof eventSourceSchema>;

export const eventSchema = z.object({
  /** The event's full name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  id: z.string(),
  volcano: z.string(),
  time: z.string(),
  duration_s: z.number(),
  type: z.string(),
  certainty: z.string().nullish().transform((v) => v ?? "known"),
  evaluation_mode: z.string(),
  evaluation_status: z.string(),
  first_station: z.string().nullish().transform((v) => v ?? ""),
  note: z.string().nullish().transform((v) => v ?? ""),
  method: z.string().nullish().transform((v) => v ?? ""),
  author: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string(),
  updated_at: z.string(),
  version: z.number(),
  deleted_at: z.string().nullish(),
  magnitude: z.number().nullish(),
  magnitude_type: z.string().nullish().transform((v) => v ?? ""),
  magnitude_method: z.string().nullish().transform((v) => v ?? ""),
  energy_j: z.number().nullish(),
  energy_method: z.string().nullish().transform((v) => v ?? ""),
  measured_at: z.string().nullish(),
  picks: z.array(pickSchema).nullish().transform((v) => v ?? []),
  amplitudes: z.array(amplitudeSchema).nullish().transform((v) => v ?? []),
  /** The preferred origin. */
  origin: originSchema.nullish().transform((v) => v ?? null),
  /** Every origin of the event, the preferred first, then newest first. */
  origins: z.array(originSchema).nullish().transform((v) => v ?? []),
  preferred_origin_id: z.string().nullish().transform((v) => v ?? ""),
  /** "" while the rule chooses; else who chose the preferred origin. */
  preferred_origin_by: z.string().nullish().transform((v) => v ?? ""),
  /** The origin the preferred magnitude was computed on. */
  magnitude_origin_id: z.string().nullish().transform((v) => v ?? ""),
  classification: classificationSchema.nullish().transform((v) => v ?? null),
  magnitudes: z.array(magnitudeEntrySchema).nullish().transform((v) => v ?? []),
  catalogue: z.string().nullish().transform((v) => v || "main"),
  /** The event this one was copied or proposed from. */
  derived_from: z.object({ catalogue: z.string(), event: z.string(), version: z.number() }).nullish().transform((v) => v ?? null),
  /** An imported event's source agency and id. */
  source: eventSourceSchema.nullish().transform((v) => v ?? null),
  focal_mechanism: focalMechanismSchema.nullish().transform((v) => v ?? null),
  moment_tensors: z.array(momentTensorSchema).nullish().transform((v) => v ?? []),
  moment_tensor: momentTensorSchema.nullish().transform((v) => v ?? null),
  preferred_moment_tensor_id: z.string().nullish().transform((v) => v ?? ""),
});

export type CatalogEvent = z.infer<typeof eventSchema>;

export const revisionSchema = z.object({
  seq: z.number(),
  event_id: z.string(),
  version: z.number(),
  at: z.string(),
  actor: z.string(),
  action: z.string(),
  document: z.unknown(),
});

export type Revision = z.infer<typeof revisionSchema>;

export const STATUSES = ["preliminary", "confirmed", "reviewed", "final", "rejected"] as const;

export type Status = (typeof STATUSES)[number];

/** What the console sends to create or update an event. Amplitudes are not sent: the magnitude application measures them. */
export type EventInput = {
  volcano: string;
  /** On create only: an event never moves to another catalogue. */
  catalogue?: string;
  time: string;
  duration_s: number;
  type: string;
  certainty: string;
  evaluation_mode: string;
  evaluation_status: string;
  first_station: string;
  note: string;
  method: string;
  picks: PickInput[];
};

/** A pick as sent: with the id of a stored pick to link it (a changed pick is stored anew). */
export type PickInput = {
  id?: string;
  sid: string;
  phase: string;
  time: string;
  mode: string;
  polarity?: string;
  onset?: string;
  uncertainty_s?: number;
  probability?: number;
  method?: string;
};
