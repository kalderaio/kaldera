import { z } from "zod";

// Mirrors contracts/go/wire/model.go. Every response is checked against this schema.

export const classificationSchema = z.enum(["public", "internal", "restricted"]);
export type Classification = z.infer<typeof classificationSchema>;

export const placementSchema = z.object({
  kind: z.enum(["geo", "local", "room", "storage", "redacted"]),
  lon: z.number().optional(),
  lat: z.number().optional(),
  elevation_m: z.number().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  rotation_deg: z.number().optional(),
  floor: z.string().optional(),
  store: z.string().optional(),
});
export type Placement = z.infer<typeof placementSchema>;

const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

const strings = z.array(z.string()).nullish().transform((v) => v ?? []);
const optString = z.string().nullish().transform((v) => v ?? "");

export const SITE_KINDS = ["office", "post", "station", "repeater", "room", "depot"] as const;
export const SITE_ROLES = [
  "operations-centre",
  "data-centre",
  "staffed-post",
  "visual-observation",
  "instrument-host",
  "telemetry-hub",
  "edge-compute",
  "depot",
  "shelter",
] as const;
export type SiteKind = (typeof SITE_KINDS)[number];
export type SiteRole = (typeof SITE_ROLES)[number];
export const LINK_KINDS = ["radio", "cellular", "satellite", "fibre", "lan"] as const;
/** Kinds of maintenance a work record names. */
export const WORK_TYPES = ["inspection", "repair", "replacement", "calibration", "cleaning", "renovation", "installation", "other"] as const;

/** A place: office, observation post, station, repeater, room or depot. What it does is its roles. */
export const siteSchema = z.object({
  id: z.string(),
  kind: z.enum(SITE_KINDS),
  roles: z.array(z.enum(SITE_ROLES)).nullish().transform((v) => v ?? []),
  /** Full name, //registry.openkaldera.org/sites/<id>. */
  name: z.string().nullish().transform((v) => v ?? ""),
  /** Stations only: the full name of the station the site is. */
  station_name: z.string().nullish().transform((v) => v ?? ""),
  display_name: z.string(),
  parent_id: optString,
  owner_unit_id: optString,
  monitors: strings,
  network_code: optString,
  code: optString,
  disciplines: strings,
  plan: z.object({ floor: optString, width_m: z.number(), depth_m: z.number(), use: optString }).nullish().transform((v) => v ?? null),
  placement: placementSchema,
  classification: classificationSchema,
  planned_only: z.boolean(),
  /** Set when the place is no longer in use: kept with its history, but takes no new links or equipment. */
  retired_at: z.string().nullish(),
  retired_reason: z.string().nullish(),
});
export type Site = z.infer<typeof siteSchema>;

/** A communications link between two places. The probe is shown only to callers with geo:restricted. */
export const linkSchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  kind: z.string(),
  from_site_id: z.string(),
  to_site_id: z.string(),
  probe: z.object({ target: z.string(), snmp: optString }).nullish().transform((v) => v ?? null),
});
export type Link = z.infer<typeof linkSchema>;
export type LinkKind = (typeof LINK_KINDS)[number];

export const ASSET_OS = ["linux", "windows", "other"] as const;
export const ACQUISITION_METHODS = ["agent-driver", "agent-program", "gateway", "legacy-script"] as const;
export const ACQUISITION_PROTOCOLS = ["modbus-tcp", "modbus-rtu-tcp", "sdi12", "serial", "tcp", "http", "scream", "other"] as const;
export const ACQUISITION_OUTPUTS = ["platform", "database", "file"] as const;
export const ACQUISITION_STATES = ["planned", "legacy", "migrating", "managed", "retired"] as const;
export type AcquisitionMethod = (typeof ACQUISITION_METHODS)[number];
export type AcquisitionProtocol = (typeof ACQUISITION_PROTOCOLS)[number];
export type AcquisitionOutput = (typeof ACQUISITION_OUTPUTS)[number];
export type AcquisitionState = (typeof ACQUISITION_STATES)[number];

/**
 * How an instrument's data is read: by which computer (an edge-computer asset), with what, over which links, and
 * where it goes. Values are kept as sent so a newer registry cannot break the document. The endpoint is blank for
 * callers without geo:restricted.
 */
export const acquisitionSchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  display_name: z.string(),
  instrument_ids: strings,
  host_asset_id: optString,
  method: z.string(),
  station_code: optString,
  protocol: z.string(),
  endpoint: optString,
  link_ids: strings,
  output: z.string(),
  output_detail: optString,
  software: optString,
  state: z.string(),
  notes: optString,
});
export type Acquisition = z.infer<typeof acquisitionSchema>;

/**
 * One stream of a gateway's source and the platform stream it becomes. A Scream! stream is named by system_id and
 * stream_id, a SeedLink stream by its SEED codes (a blank location is "").
 */
export const gatewayStreamSchema = z.object({
  system_id: optString,
  stream_id: optString,
  network: optString,
  station: optString,
  location: optString,
  channel: optString,
  sid: z.string(),
});
export type GatewayStream = z.infer<typeof gatewayStreamSchema>;

export const GATEWAY_SOURCE_KINDS = ["scream", "seedlink"] as const;
export type GatewaySourceKind = (typeof GATEWAY_SOURCE_KINDS)[number];

/**
 * What a SeedLink source requests: stations as NET_STA, optional selectors ([LL]CCC[.T], ? wildcard, ! excludes),
 * and where a station starts the first time it is read (RFC 3339; empty reads live only).
 */
export const seedlinkRequestSchema = z.object({ stations: strings, select: strings, begin: optString });
export type SeedLinkRequest = z.infer<typeof seedlinkRequestSchema>;

/** A data server a gateway reads, by the id its local file gives it, and the mapping of its streams. */
export const gatewaySourceSchema = z.object({
  id: z.string(),
  kind: z.string(),
  streams: list(gatewayStreamSchema),
  seedlink: seedlinkRequestSchema.nullish().transform((v) => v ?? null),
});
export type GatewaySource = z.infer<typeof gatewaySourceSchema>;

/**
 * An acquisition gateway as the registry holds it: what it reads and how each stream is named. The gateway receives
 * this as its desired state and applies it without a restart.
 */
export const gatewaySchema = z.object({
  id: z.string(),
  display_name: z.string(),
  host_asset_id: optString,
  canary_sid: optString,
  link_ids: strings,
  sources: list(gatewaySourceSchema),
});
export type Gateway = z.infer<typeof gatewaySchema>;

export const networkDocSchema = z.object({
  organization: z.object({ id: z.string(), display_name: z.string() }),
  units: list(z.object({
    id: z.string(), display_name: z.string(), kind: z.string(), organization_id: z.string(), volcano_ids: strings,
  })),
  volcanoes: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), display_name: z.string(), gvp_number: z.string(), country: z.string(), type: z.string(),
    placement: placementSchema, classification: classificationSchema,
  })),
  networks: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), code: z.string(), display_name: z.string(), organization_id: z.string(),
    volcano_ids: z.array(z.string()).nullish().transform((v) => v ?? []), classification: classificationSchema,
  })),
  sites: list(siteSchema),
  instruments: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), site_id: z.string(), kind: z.string(), model: z.string(), serial: z.string(),
    placement: placementSchema,
  })),
  sensor_channels: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), instrument_id: z.string(), location: z.string(), code: z.string(), unit: z.string(),
    sample_rate_hz: z.number(), telemetry_channel_id: z.string(),
  })),
  links: list(linkSchema),
  assets: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), asset_tag: z.string(), kind: z.string(), model: z.string(), serial: z.string(),
    lifecycle: z.string(), site_id: optString, placement: placementSchema, os: optString,
  })),
  acquisitions: list(acquisitionSchema),
  gateways: list(gatewaySchema),
  events: list(z.object({
    id: z.string(), at: z.string(), actor: z.string(), object_type: z.string(), object_id: z.string(),
    object_name: z.string().nullish().transform((v) => v ?? ""),
    kind: z.string(), summary: z.string(), detail: z.string().nullish().transform((v) => v ?? ""),
    attachment_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
    corrects: z.string().nullish(),
    performed_at: z.string().nullish(),
    concerns: z.string().nullish(),
    work_type: z.string().nullish(),
    performed_by: z.string().nullish(),
    site_id: z.string().nullish(),
    prev_hash: z.string(), hash: z.string(),
  })),
  attachments: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), object_type: z.string(), object_id: z.string(), kind: z.string(), filename: z.string(),
    content_type: z.string(), size: z.number(), sha256: z.string().nullish().transform((v) => v ?? ""),
    captured_at: z.string().nullish().transform((v) => v ?? ""), uploaded: z.string(), uploader: z.string(),
    classification: classificationSchema, metadata_stripped: z.boolean(),
  })),
  datasets: list(z.object({
    id: z.string(), name: z.string().nullish().transform((v) => v ?? ""), kind: z.string(), title: z.string(), site_id: z.string().nullish().transform((v) => v ?? ""),
    instrument_id: z.string().nullish().transform((v) => v ?? ""), captured_from: z.string(), captured_to: z.string(),
    processing_level: z.string(), derived_from: z.array(z.string()).nullish().transform((v) => v ?? []),
    processor: z.string().nullish().transform((v) => v ?? ""),
    attachment_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
    recorder: z.string(), notes: z.string().nullish().transform((v) => v ?? ""),
  })),
  manual_observations: list(z.object({
    id: z.string(), site_id: z.string(), observed_from_site_id: optString, parameter: z.string(), value: z.number(), unit: z.string(),
    method: z.string().nullish().transform((v) => v ?? ""), observer: z.string().nullish().transform((v) => v ?? ""),
    observed_at: z.string(), recorded: z.string(), recorder: z.string(),
    notes: z.string().nullish().transform((v) => v ?? ""),
  })),
});
export type NetworkDocument = z.infer<typeof networkDocSchema>;
