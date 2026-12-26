/** The obslog service's documents, parsed at the boundary. */
import { z } from "zod";

export const BASE = "/api/obslog/v1";

const str = z.string().nullish().transform((v) => v ?? "");
const strOrNull = z.string().nullish().transform((v) => v ?? null);
const num = z.number().nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(t: T) => z.array(t).nullish().transform((v) => (v ?? []) as z.infer<T>[]);

export const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const WEATHERS = ["clear", "partly_cloudy", "overcast", "fog", "drizzle", "rain", "heavy_rain", "storm"] as const;
export const VISIBILITIES = ["good", "moderate", "poor", "nil"] as const;
export const SUMMITS = ["clear", "partly_covered", "covered"] as const;
export const PLUME_COLOURS = ["white", "grey", "dark_grey", "black"] as const;
export const INTENSITIES = ["thin", "moderate", "thick"] as const;
export const DRIFTS = [...DIRECTIONS, "vertical"] as const;
export const ACTIVITY_KINDS = ["avalanche", "rockfall", "pyroclastic_flow"] as const;
export const GLOWS = ["none", "weak", "moderate", "strong"] as const;
export const SOUNDS = ["rumble", "booming", "explosion", "roar"] as const;
export const REPORT_KINDS = ["six_hourly", "daily", "weekly", "monthly"] as const;
export const REPORT_STATUSES = ["draft", "submitted", "signed"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const volcanoSchema = z.object({ id: z.string(), display_name: str, timezone: z.string().catch("UTC") });
export type Volcano = z.infer<typeof volcanoSchema>;

export const shiftSchema = z.object({
  id: z.string(),
  post_id: z.string(),
  volcano: str,
  start: z.string(),
  end: z.string(),
  status: z.enum(["open", "signed"]),
  observers: list(z.string()),
  entry_count: z.number().catch(0),
  signed_by: str,
  signed_at: strOrNull,
  sign_comment: str,
});
export type Shift = z.infer<typeof shiftSchema>;

export const postSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  display_name: z.string(),
  lat: num,
  lon: num,
  elevation_m: num,
  view_azimuth_deg: z.number().catch(0),
  distance_km: num,
  camera_sid: str,
  active: z.boolean(),
  notes: str,
  sample: z.boolean().catch(false),
  current_shift: shiftSchema.nullish().transform((v) => v ?? null),
});
export type Post = z.infer<typeof postSchema>;

export const plumeSchema = z.object({
  observed: z.boolean().catch(false),
  colour: z.enum(["", ...PLUME_COLOURS]).catch(""),
  intensity: z.enum(["", ...INTENSITIES]).catch(""),
  height_m: num,
  drift: z.enum(["", ...DRIFTS]).catch(""),
});
export type Plume = z.infer<typeof plumeSchema>;

export const activitySchema = z.object({
  kind: z.enum(ACTIVITY_KINDS),
  direction: z.enum(DIRECTIONS),
  runout_m: num,
  count: z.number().catch(1),
  place: str,
});
export type Activity = z.infer<typeof activitySchema>;

export const frameSchema = z.object({ sid: z.string(), sha256: z.string(), start: z.string(), station: str });
export type Frame = z.infer<typeof frameSchema>;

export const entrySchema = z.object({
  id: z.string(),
  post_id: z.string(),
  shift_id: z.string(),
  volcano: str,
  observed_at: z.string(),
  weather: z.enum(WEATHERS),
  visibility: z.enum(VISIBILITIES),
  visibility_km: num,
  summit: z.enum(SUMMITS),
  plume: plumeSchema,
  activity: list(activitySchema),
  incandescence: z.enum(GLOWS).catch("none"),
  sounds: list(z.enum(SOUNDS)),
  notes: str,
  frames: list(frameSchema),
  signed: z.boolean().catch(false),
  created_by: str,
  updated_by: str,
  updated_at: str,
});
export type Entry = z.infer<typeof entrySchema>;
export type EntryInput = Omit<Entry, "id" | "shift_id" | "volcano" | "signed" | "created_by" | "updated_by" | "updated_at"> & { post_id: string };

export const shiftWithEntriesSchema = shiftSchema.extend({ entries: list(entrySchema) });

export const settingsSchema = z.object({
  shift_hours: z.number().catch(6),
  shift_start_hour: z.number().catch(0),
  broadcast_groups: list(z.string()),
  broadcast_priority: z.enum(["routine", "advisory"]).catch("routine"),
  updated_at: strOrNull,
  updated_by: str,
});
export type Settings = z.infer<typeof settingsSchema>;

const sectionShape = { status: z.enum(["ok", "unavailable", "forbidden", "not_configured"]).catch("unavailable"), error: str };
const series = list(z.number().nullable());

export const snapshotSchema = z.object({
  computed_at: z.string(),
  bin: z.enum(["hour", "day"]),
  bins: list(z.string()),
  seismicity: z.object({ ...sectionShape, types: list(z.string()), counts: z.record(z.string(), list(z.number())).catch({}), total: list(z.number()), totals: z.record(z.string(), z.number()).catch({}), events: z.number().catch(0), energy_j: z.number().catch(0) }),
  rsam: z.object({ ...sectionShape, stations: list(z.object({ station: z.string(), sid: str, level: series, peak: series })) }),
  deformation: z.object({
    ...sectionShape,
    window_from: str,
    window_to: str,
    baselines: list(z.object({ id: z.string(), a: str, b: str, length_m: z.number().catch(0), change_mm: z.number().catch(0), rate: z.number().catch(0) })),
    tilt: list(z.object({ station: z.string(), t: list(z.string()), radial: series, change_urad: num })),
  }),
  lahar: z.object({
    ...sectionShape,
    rain: list(z.object({ river: z.string(), display_name: str, mm: series, total_mm: z.number().catch(0) })),
    flow_events: list(z.object({ id: z.string(), river_id: str, detected_at: z.string(), status: str })),
    lahars: list(z.object({ id: z.string(), river_id: str, started_at: z.string(), ended_at: strOrNull, furthest_km: num, volume_m3: num })),
  }),
  aviation: z.object({ ...sectionShape, notices: list(z.object({ id: z.string(), number: strOrNull, sent_at: strOrNull, current_code: str, previous_code: strOrNull, cloud_height_m: num })) }),
  observations: z.object({
    ...sectionShape,
    entries: z.number().catch(0),
    posts: list(z.string()),
    plume_height_m: series,
    events: list(z.number()),
    incandescence: list(z.number()),
    max_runout_m: num,
    by_direction: list(z.object({ direction: z.enum(DIRECTIONS), count: z.number(), max_runout_m: num })),
    by_place: list(z.object({ kind: z.enum(ACTIVITY_KINDS), place: str, direction: z.enum(DIRECTIONS), count: z.number(), max_runout_m: num })),
    summit_seen: z.number().catch(0),
    shifts: z.number().catch(0),
    shifts_signed: z.number().catch(0),
    items: list(z.object({ id: z.string(), post_id: z.string(), observed_at: z.string(), summit: z.enum(SUMMITS).catch("clear"), plume: plumeSchema, activity: list(activitySchema), incandescence: z.enum(GLOWS).catch("none"), sounds: list(z.string()), notes: str, frames: list(frameSchema) })),
  }),
  level: z.object({
    ...sectionShape,
    at_start: strOrNull,
    at_end: strOrNull,
    changes: list(z.object({ level: z.string(), previous: strOrNull, at: z.string() })),
    assessments: list(z.object({ id: z.string(), kind: str, level: strOrNull, period_start: z.string(), period_end: z.string(), published_at: strOrNull, summary_en: str, summary_id: str })),
  }),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type SectionKey = "seismicity" | "rsam" | "deformation" | "lahar" | "aviation" | "observations" | "level";

export const publicationSchema = z.object({
  report_id: z.string(),
  status: z.enum(["pending", "sent", "awaiting_approval", "failed"]).catch("pending"),
  broadcast_id: strOrNull,
  groups: list(z.string()),
  reason: str,
  retryable: z.boolean().catch(false),
  published_by: str,
  published_at: z.string(),
  totals: z.object({ total: z.number(), delivered: z.number(), pending: z.number(), failed: z.number() }).catch({ total: 0, delivered: 0, pending: 0, failed: 0 }),
});
export type Publication = z.infer<typeof publicationSchema>;

export const BLOCK_TYPES = ["letterhead", "heading", "text", "table", "chart", "picture", "signature", "page_break"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export const FILLS = ["standard", "confirm", "write"] as const;
export type Fill = (typeof FILLS)[number];
export const TABLE_SHOWS = ["quakes", "flows", "rain", "lines"] as const;
export const CHART_SHOWS = ["quakes", "lines", "rain", "plume"] as const;

export const blockSchema = z.object({
  id: z.string(),
  type: z.enum(BLOCK_TYPES),
  text: str,
  fill: z.enum(FILLS).optional(),
  hint: z.string().optional(),
  show: z.string().optional(),
  days: z.number().optional(),
  lines: z.array(z.string()).optional(),
  picture: z.string().optional(),
  confirmed: z.boolean().optional(),
  skipped: z.boolean().optional(),
  width: z.number().optional(),
  added: z.boolean().optional(),
});
export type Block = z.infer<typeof blockSchema>;

export const layoutSchema = z.object({
  title: z.string(),
  language: z.enum(["en", "id"]),
  letterhead: z.object({ logo: str, lines: list(z.string()) }),
  footer: str,
  blocks: z.array(blockSchema),
});
export type Layout = z.infer<typeof layoutSchema>;

export const templateSchema = layoutSchema.extend({
  volcano: z.string(),
  kinds: z.array(z.enum(REPORT_KINDS)),
  version: z.number(),
  updated_at: strOrNull,
  updated_by: str,
});
export type Template = z.infer<typeof templateSchema>;

export const documentSchema = layoutSchema.extend({
  values: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  trend: z.object({ days: list(z.string()), counts: z.record(z.string(), z.array(z.number())).catch({}) }).nullish().transform((v) => v ?? null),
  lines: list(z.object({ id: z.string(), title: str, kind: str, t: list(z.string()), m: list(z.number()) })),
  type_names: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  previous: z.record(z.string(), z.number()).nullish().transform((v) => v ?? null),
});
export type ReportDocument = z.infer<typeof documentSchema>;

export const pictureSchema = z.object({ id: z.string(), type: z.enum(["image/jpeg", "image/png"]), data: z.string() });

export const reportSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  volcano_name: str,
  kind: z.enum(REPORT_KINDS),
  period_start: z.string(),
  period_end: z.string(),
  timezone: z.string().catch("UTC"),
  version: z.number().catch(1),
  corrects: strOrNull,
  revision: z.number().catch(0),
  correction_note: str,
  corrected_by: strOrNull,
  status: z.enum(REPORT_STATUSES),
  narrative: str,
  recommendations: str,
  document: documentSchema.nullish().transform((v) => v ?? null),
  data: snapshotSchema.nullish().transform((v) => v ?? null),
  created_by: str,
  created_at: z.string(),
  submitted_by: str,
  signed_by: str,
  signed_at: strOrNull,
  return_comment: str,
  publication: publicationSchema.nullish().transform((v) => v ?? null),
  history: list(z.object({ at: z.string(), by: str, action: z.string(), comment: str })),
});
export type Report = z.infer<typeof reportSchema>;

export const deliveriesSchema = z.object({
  publication: publicationSchema.nullish().transform((v) => v ?? null),
  recipients: list(z.object({ contact_id: z.string(), channel: str, status: str, reason: str })),
  broadcast_status: str,
});
