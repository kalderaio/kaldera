/** The aviation service's documents, parsed at the boundary. */
import { z } from "zod";
import { ACTIVITY, CLOUD_KINDS, COLOUR_CODES, DURATION_KINDS, HEIGHT_REFS, HEIGHT_UNITS, MOVEMENTS } from "../model/vona";

export const BASE = "/api/aviation/v1";

const str = z.string().nullish().transform((v) => v ?? "");
const strOrNull = z.string().nullish().transform((v) => v ?? null);
const numOrNull = z.number().nullish().transform((v) => v ?? null);

export const codeSchema = z.enum([...COLOUR_CODES, "nil"]);

export const fieldsShape = {
  volcano: z.string(),
  status_indicator: z.enum(["", "TEST", "EXER"]).catch(""),
  volcano_name: str,
  volcano_number: str,
  lat: numOrNull,
  lon: numOrNull,
  area: str,
  source_elev_m: numOrNull,
  source_elev_unit: z.enum(["M", "FT"]).catch("M"),
  current_code: codeSchema,
  svo: str,
  activity: z.enum(ACTIVITY),
  last_emission_at: strOrNull,
  onset_kind: z.enum(["time", "unknown", "nil"]),
  onset_at: strOrNull,
  duration_kind: z.enum(DURATION_KINDS),
  duration_value: numOrNull,
  cloud_kind: z.enum(CLOUD_KINDS),
  cloud_height_m: numOrNull,
  cloud_unit: z.enum(HEIGHT_UNITS),
  cloud_ref: z.enum(HEIGHT_REFS),
  cloud_above: z.boolean().nullish().transform((v) => !!v),
  height_source: str,
  movement: z.enum(MOVEMENTS),
  contacts: str,
  remarks: str,
  next_kind: z.enum(["conditional", "by"]),
  next_at: strOrNull,
};

export const NOTICE_STATUSES = ["draft", "pending_approval", "sent"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];

export const historySchema = z.object({ at: z.string(), by: z.string(), action: z.enum(["created", "edited", "submitted", "returned", "approved", "sent", "corrected", "retried"]), comment: str });

export const DELIVERY_STATUSES = ["pending", "queued", "sent", "delivered", "read", "failed", "excluded", "cancelled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const deliverySchema = z.object({
  recipient_id: z.string(),
  recipient_name: z.string(),
  kind: z.string(),
  channel: z.enum(["email", "aftn"]),
  address: str,
  contact_id: strOrNull,
  status: z.enum(DELIVERY_STATUSES),
  reason: str,
  retryable: z.boolean().nullish().transform((v) => !!v),
  updated_at: strOrNull,
  events: z.array(z.object({ at: z.string(), status: z.string(), detail: str })).nullish().transform((v) => v ?? []),
});

export const deliveryTotalsSchema = z.object({ total: z.number(), delivered: z.number(), pending: z.number(), failed: z.number() });

export const noticeSchema = z.object({
  name: str,
  id: z.string(),
  status: z.enum(NOTICE_STATUSES),
  ...fieldsShape,
  number: strOrNull,
  issued_at: strOrNull,
  previous_code: codeSchema.nullish().transform((v) => v ?? null),
  text: strOrNull,
  subject: strOrNull,
  corrects: strOrNull,
  corrected_by: strOrNull,
  observation_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
  created_at: z.string(),
  created_by: str,
  updated_at: z.string(),
  submitted_by: str,
  approved_by: str,
  sent_at: strOrNull,
  sent_by: str,
  return_comment: str,
  broadcast_id: strOrNull,
  delivery: deliveryTotalsSchema.nullish().transform((v) => v ?? null),
  history: z.array(historySchema).nullish().transform((v) => v ?? []),
});

export const dueSchema = z.object({
  state: z.enum(["none", "ok", "soon", "overdue"]),
  due_at: strOrNull,
  reason: z.enum(["interval", "eruption", "next_by"]).nullish().transform((v) => v ?? null),
});

export const volcanoStateSchema = z.object({
  volcano: z.string(),
  colour_code: codeSchema,
  previous_code: codeSchema.nullish().transform((v) => v ?? null),
  since: strOrNull,
  last_notice: z
    .object({ id: z.string(), number: z.string(), sent_at: z.string(), current_code: codeSchema, activity: z.enum(ACTIVITY), cloud_height_m: numOrNull, cloud_ref: z.enum(HEIGHT_REFS), movement: z.enum(MOVEMENTS).catch("unknown") })
    .nullish()
    .transform((v) => v ?? null),
  open: z.object({ id: z.string(), status: z.enum(NOTICE_STATUSES) }).nullish().transform((v) => v ?? null),
  due: dueSchema,
  history: z.array(z.object({ code: codeSchema, since: z.string(), notice_id: z.string() })).nullish().transform((v) => v ?? []),
});

export const OBS_SOURCES = ["visual", "camera", "pilot", "satellite", "radar", "other"] as const;
export type ObsSource = (typeof OBS_SOURCES)[number];
export const OBS_COLOURS = ["white", "grey", "dark", "unknown"] as const;
export const OBS_DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW", "vertical", "unknown"] as const;

export const frameSchema = z.object({ sid: z.string(), sha256: z.string(), start: z.string(), station: str });

export const observationSchema = z.object({
  name: str,
  id: z.string(),
  volcano: z.string(),
  observed_at: z.string(),
  height_m: numOrNull,
  height_ref: z.enum(HEIGHT_REFS),
  top_obscured: z.boolean().nullish().transform((v) => !!v),
  direction: z.enum(OBS_DIRECTIONS),
  source: z.enum(OBS_SOURCES),
  colour: z.enum(OBS_COLOURS),
  notes: str,
  frames: z.array(frameSchema).nullish().transform((v) => v ?? []),
  created_by: str,
  created_at: z.string(),
  updated_at: z.string(),
});

export const RECIPIENT_KINDS = ["vaac", "acc", "mwo", "ais", "airline", "airport", "other"] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

export const recipientSchema = z.object({
  name: str,
  id: z.string(),
  display_name: z.string(),
  kind: z.enum(RECIPIENT_KINDS),
  channel: z.enum(["email", "aftn"]),
  address: z.string(),
  broadcast_contact_id: strOrNull,
  active: z.boolean(),
  notes: str,
});

export const BROADCAST_PRIORITIES = ["routine", "advisory", "warning", "emergency"] as const;

export const settingsSchema = z.object({
  svo: z.string(),
  contacts: z.string(),
  cloud_unit: z.enum(HEIGHT_UNITS),
  elev_unit: z.enum(["M", "FT"]),
  numbering: z.object({ carry_over: z.array(z.object({ volcano: z.string(), year: z.number(), last_number: z.number() })).nullish().transform((v) => v ?? []) }),
  reissue: z.object({ yellow_days: numOrNull, orange_days: numOrNull, red_hours: numOrNull, eruption_hours: numOrNull, honour_next_by: z.boolean() }),
  two_person_rule: z.boolean(),
  broadcast_priority: z.enum(BROADCAST_PRIORITIES),
  aftn: z.object({ enabled: z.boolean(), originator: str, priority: z.enum(["FF", "GG"]) }),
  eruption_types: z.array(z.string()).nullish().transform((v) => v ?? []),
  updated_at: strOrNull,
  updated_by: str,
});

export type Notice = z.infer<typeof noticeSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type VolcanoState = z.infer<typeof volcanoStateSchema>;
export type Observation = z.infer<typeof observationSchema>;
export type ObservationInput = Omit<Observation, "name" | "id" | "created_by" | "created_at" | "updated_at">;
export type Recipient = z.infer<typeof recipientSchema>;
export type RecipientInput = Omit<Recipient, "name" | "id">;
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsInput = Omit<Settings, "updated_at" | "updated_by">;
