import { z } from "zod";

export const CHANNEL_KINDS = ["whatsapp", "email", "sms", "telegram"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const LANGUAGES = ["id", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export const PRIORITIES = ["routine", "advisory", "warning", "emergency"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const ORG_TYPES = ["disaster_management", "local_government", "village", "school", "police", "health", "media", "observatory", "community", "other"] as const;
export type OrgType = (typeof ORG_TYPES)[number];

export const GROUP_COLOURS = ["slate", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"] as const;
export type GroupColour = (typeof GROUP_COLOURS)[number];

export const PURPOSES = ["activity_level", "ashfall", "road_closure", "evacuation", "drill", "meeting", "general"] as const;
export type Purpose = (typeof PURPOSES)[number];

export const CONSENT_SOURCES = ["form", "import", "verbal", "written", "web_form", "keyword_stop", "keyword_start", "manual"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

const str = () => z.string().nullish().transform((v) => v ?? "");
const when = () => z.string().nullish().transform((v) => v ?? null);
const strs = () => z.array(z.string()).nullish().transform((v) => v ?? []);

export const consentSchema = z.object({ status: z.enum(["opted_in", "opted_out"]), at: z.string(), source: z.enum(CONSENT_SOURCES) });
export type Consent = z.infer<typeof consentSchema>;
const consentMap = z
  .object({ whatsapp: consentSchema.optional(), email: consentSchema.optional(), sms: consentSchema.optional(), telegram: consentSchema.optional() })
  .nullish()
  .transform((v) => v ?? {});

export const PHONE_LABELS = ["mobile", "work", "home", "other"] as const;
export const EMAIL_LABELS = ["work", "personal", "other"] as const;

export const contactSchema = z.object({
  name: str(),
  id: z.string(),
  display_name: z.string(),
  organisation_id: when(),
  organisation_name: str(),
  role: str(),
  region: str(),
  language: z.enum(LANGUAGES),
  phones: z.array(z.object({ label: z.enum(PHONE_LABELS), number: z.string() })).nullish().transform((v) => v ?? []),
  emails: z.array(z.object({ label: z.enum(EMAIL_LABELS), address: z.string() })).nullish().transform((v) => v ?? []),
  whatsapp: str(),
  telegram: str(),
  notes: str(),
  groups: strs(),
  consent: consentMap,
  created_at: z.string(),
  updated_at: z.string(),
  updated_by: str(),
});
export type Contact = z.infer<typeof contactSchema>;

export type ContactInput = {
  display_name: string;
  organisation_id: string | null;
  role: string;
  region: string;
  language: Language;
  phones: { label: (typeof PHONE_LABELS)[number]; number: string }[];
  emails: { label: (typeof EMAIL_LABELS)[number]; address: string }[];
  whatsapp: string;
  telegram: string;
  notes: string;
  groups: string[];
  consent?: Partial<Record<ChannelKind, { status: Consent["status"]; source: ConsentSource }>>;
};

export const contactsResponseSchema = z.object({ contacts: z.array(contactSchema) });

export const ACTIVITY_KINDS = ["created", "updated", "consent", "merged", "message", "reply"] as const;
export const activitySchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.enum(ACTIVITY_KINDS),
  actor: str(),
  fields: strs(),
  channel: z.enum(CHANNEL_KINDS).nullish().transform((v) => v ?? null),
  status: str(),
  source: str(),
  broadcast_id: str(),
  broadcast_title: str(),
  text: str(),
});
export type Activity = z.infer<typeof activitySchema>;
export const activityResponseSchema = z.object({ activity: z.array(activitySchema) });

export const duplicateSchema = z.object({ contacts: z.array(z.string()), reasons: z.array(z.enum(["same_email", "same_phone", "similar_name"])) });
export type Duplicate = z.infer<typeof duplicateSchema>;
export const duplicatesResponseSchema = z.object({ duplicates: z.array(duplicateSchema) });

export const organisationSchema = z.object({
  name: str(),
  id: z.string(),
  display_name: z.string(),
  type: z.enum(ORG_TYPES),
  region: str(),
  phone: str(),
  email: str(),
  website: str(),
  notes: str(),
  contact_count: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Organisation = z.infer<typeof organisationSchema>;
export type OrganisationInput = Pick<Organisation, "display_name" | "type" | "region" | "phone" | "email" | "website" | "notes">;
export const organisationsResponseSchema = z.object({ organisations: z.array(organisationSchema) });

export const segmentRulesSchema = z.object({
  regions: strs(),
  org_types: z.array(z.enum(ORG_TYPES)).nullish().transform((v) => v ?? []),
  organisations: strs(),
  languages: z.array(z.enum(LANGUAGES)).nullish().transform((v) => v ?? []),
  groups: strs(),
  has_channel: z.array(z.enum(CHANNEL_KINDS)).nullish().transform((v) => v ?? []),
});
export type SegmentRules = z.infer<typeof segmentRulesSchema>;

export const groupSchema = z.object({
  name: str(),
  id: z.string(),
  display_name: z.string(),
  description: str(),
  colour: z.enum(GROUP_COLOURS),
  kind: z.enum(["static", "dynamic"]),
  rules: segmentRulesSchema.nullish().transform((v) => v ?? null),
  member_count: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Group = z.infer<typeof groupSchema>;
export type GroupInput = Pick<Group, "display_name" | "description" | "colour" | "kind" | "rules">;
export const groupsResponseSchema = z.object({ groups: z.array(groupSchema) });

export const CHANNEL_STATUSES = ["connected", "not_configured", "error"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
export const channelSchema = z.object({
  name: str(),
  id: z.enum(CHANNEL_KINDS),
  status: z.enum(CHANNEL_STATUSES),
  status_detail: str(),
  sender: str(),
  /** Which provider sends it: simulated (nothing leaves), smtp, whatsapp_cloud, sms_http or telegram_bot. */
  provider: str(),
  config: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  secrets_set: strs(),
  daily_quota: z.number(),
  used_today: z.number(),
  rate_per_minute: z.number(),
  cost_per_message: z.number(),
  currency: str(),
  requires_opt_in: z.boolean(),
  last_test: z.object({ at: z.string(), to: z.string(), ok: z.boolean(), detail: str() }).nullish().transform((v) => v ?? null),
  updated_at: z.string(),
});
export type Channel = z.infer<typeof channelSchema>;
export type ChannelUpdate = { config: Record<string, string>; secrets: Record<string, string>; daily_quota: number; rate_per_minute: number; requires_opt_in: boolean };
export const channelsResponseSchema = z.object({ channels: z.array(channelSchema) });
export const testResultSchema = z.object({ ok: z.boolean(), detail: str(), at: z.string() });

export const WA_APPROVALS = ["not_submitted", "pending", "approved", "rejected"] as const;
export type WaApproval = (typeof WA_APPROVALS)[number];
export const variantSchema = z.object({
  language: z.enum(LANGUAGES),
  email_subject: str(),
  email_body: str(),
  whatsapp_body: str(),
  whatsapp_approval: z.enum(WA_APPROVALS).nullish().transform((v) => v ?? "not_submitted"),
  whatsapp_reason: str(),
  sms_body: str(),
  telegram_body: str(),
});
export type Variant = z.infer<typeof variantSchema>;
export type VariantInput = Omit<Variant, "whatsapp_approval" | "whatsapp_reason">;

export const TEMPLATE_STATUSES = ["draft", "in_review", "approved", "rejected"] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];
export const reviewSchema = z.object({ by: z.string(), at: z.string(), comment: str(), decision: z.enum(["approved", "rejected"]) });
export const templateSchema = z.object({
  name: str(),
  id: z.string(),
  display_name: z.string(),
  purpose: z.enum(PURPOSES),
  priority: z.enum(PRIORITIES),
  status: z.enum(TEMPLATE_STATUSES),
  version: z.number(),
  variants: z.array(variantSchema),
  variables: strs(),
  review: reviewSchema.nullish().transform((v) => v ?? null),
  versions: z.array(z.object({ version: z.number(), at: z.string(), by: z.string(), note: str() })).nullish().transform((v) => v ?? []),
  updated_at: z.string(),
  updated_by: str(),
});
export type Template = z.infer<typeof templateSchema>;
export type TemplateInput = { display_name: string; purpose: Purpose; priority: Priority; variants: VariantInput[]; note?: string };
export const templatesResponseSchema = z.object({ templates: z.array(templateSchema) });

export const capSchema = z.object({
  event: str(),
  severity: z.enum(["extreme", "severe", "moderate", "minor", "unknown"]),
  urgency: z.enum(["immediate", "expected", "future", "past", "unknown"]),
  certainty: z.enum(["observed", "likely", "possible", "unlikely", "unknown"]),
  area: str(),
  expires: when(),
  instruction: str(),
});
export type Cap = z.infer<typeof capSchema>;

export const audienceSchema = z.object({ groups: strs(), organisations: strs(), contacts: strs(), exclude: strs() });
export type Audience = z.infer<typeof audienceSchema>;

export const STAT_KEYS = ["queued", "sent", "delivered", "read", "failed", "cancelled"] as const;
export const statsSchema = z.object({
  total: z.number(),
  queued: z.number(),
  sent: z.number(),
  delivered: z.number(),
  read: z.number(),
  failed: z.number(),
  cancelled: z.number(),
  excluded: z.number(),
});
export type Stats = z.infer<typeof statsSchema>;

export const BROADCAST_STATUSES = ["draft", "pending_approval", "approved", "scheduled", "sending", "sent", "cancelled", "failed"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export const TIMEZONES = ["Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura", "UTC"] as const;

export const broadcastSchema = z.object({
  name: str(),
  id: z.string(),
  title: z.string(),
  status: z.enum(BROADCAST_STATUSES),
  priority: z.enum(PRIORITIES),
  cap: capSchema.nullish().transform((v) => v ?? null),
  audience: audienceSchema,
  channels: z.array(z.enum(CHANNEL_KINDS)),
  fallback_sms: z.boolean(),
  template_id: when(),
  template_version: z.number().nullish().transform((v) => v ?? null),
  language_mode: z.enum(["auto", "id", "en"]),
  content: z.array(variantSchema),
  variables: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  request_ack: z.boolean(),
  scheduled_at: when(),
  timezone: z.string(),
  held_until: when(),
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
  submitted_at: when(),
  submitted_by: str(),
  review: reviewSchema.nullish().transform((v) => v ?? null),
  sent_at: when(),
  sent_by: str(),
  cancelled_at: when(),
  cancelled_by: str(),
  recipient_count: z.number(),
  stats: z.record(z.string(), statsSchema).nullish().transform((v) => (v ?? {}) as Partial<Record<ChannelKind, Stats>>),
  totals: statsSchema,
  acknowledged: z.number(),
  replies: z.number(),
});
export type Broadcast = z.infer<typeof broadcastSchema>;
export type BroadcastInput = Pick<
  Broadcast,
  "title" | "priority" | "cap" | "audience" | "channels" | "fallback_sms" | "template_id" | "language_mode" | "content" | "variables" | "request_ack" | "scheduled_at" | "timezone"
>;
export const broadcastsResponseSchema = z.object({ broadcasts: z.array(broadcastSchema) });

export const RECIPIENT_STATUSES = ["queued", "sent", "delivered", "read", "failed", "cancelled"] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];
export const recipientSchema = z.object({
  id: z.string(),
  contact_id: z.string(),
  display_name: z.string(),
  organisation_name: str(),
  channel: z.enum(CHANNEL_KINDS),
  address: str(),
  language: z.enum(LANGUAGES),
  status: z.enum(RECIPIENT_STATUSES),
  reason: str(),
  retryable: z.boolean(),
  attempt: z.number(),
  fallback_of: z.enum(CHANNEL_KINDS).nullish().transform((v) => v ?? null),
  acknowledged_at: when(),
  updated_at: when(),
  events: z.array(z.object({ at: z.string(), status: z.string(), detail: str() })),
});
export type Recipient = z.infer<typeof recipientSchema>;
export const exclusionSchema = z.object({ contact_id: z.string(), display_name: z.string(), channel: z.enum(CHANNEL_KINDS), reason: z.enum(["no_address", "opted_out", "no_opt_in", "suppressed"]) });
export type Exclusion = z.infer<typeof exclusionSchema>;
export const recipientsResponseSchema = z.object({ recipients: z.array(recipientSchema), excluded: z.array(exclusionSchema) });

export const EXCLUSION_REASONS = ["no_address", "opted_out", "no_opt_in", "suppressed"] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];
export const channelReachSchema = z.object({
  reachable: z.number(),
  no_address: z.number(),
  opted_out: z.number(),
  no_opt_in: z.number(),
  suppressed: z.number(),
  quota_remaining: z.number(),
  messages: z.number(),
  cost: z.number(),
});
export type ChannelReach = z.infer<typeof channelReachSchema>;
export const audiencePreviewSchema = z.object({
  contacts: z.number(),
  languages: z.object({ id: z.number(), en: z.number() }),
  channels: z.record(z.string(), channelReachSchema).transform((v) => v as Partial<Record<ChannelKind, ChannelReach>>),
  unreachable: z.number(),
  recipients: z.number(),
  currency: str(),
  sample: z.array(z.object({ id: z.string(), display_name: z.string() })),
});
export type AudiencePreview = z.infer<typeof audiencePreviewSchema>;

export const REPLY_KINDS = ["ack", "stop", "question", "other"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];
export const replySchema = z.object({
  name: str(),
  id: z.string(),
  broadcast_id: z.string(),
  broadcast_title: str(),
  contact_id: z.string(),
  display_name: z.string(),
  channel: z.enum(CHANNEL_KINDS),
  text: z.string(),
  kind: z.enum(REPLY_KINDS),
  received_at: z.string(),
  handled: z.boolean(),
  handled_by: str(),
  handled_at: when(),
});
export type Reply = z.infer<typeof replySchema>;
export const repliesResponseSchema = z.object({ replies: z.array(replySchema) });

export const settingsSchema = z.object({
  quiet_hours: z.object({ enabled: z.boolean(), start: z.string(), end: z.string(), timezone: z.string() }),
  approval_priorities: z.array(z.enum(PRIORITIES)),
  default_timezone: z.string(),
  retention_days: z.number(),
  stop_keywords: z.array(z.string()),
  ack_keywords: z.array(z.string()),
});
export type Settings = z.infer<typeof settingsSchema>;

export const SUPPRESSION_REASONS = ["hard_bounce", "complaint", "invalid_number", "manual"] as const;
export const suppressionSchema = z.object({
  name: str(),
  id: z.string(),
  channel: z.enum(CHANNEL_KINDS),
  address: z.string(),
  reason: z.enum(SUPPRESSION_REASONS),
  note: str(),
  created_at: z.string(),
  created_by: str(),
});
export type Suppression = z.infer<typeof suppressionSchema>;
export const suppressionsResponseSchema = z.object({ suppressions: z.array(suppressionSchema) });

export const importResultSchema = z.object({ created: z.number(), updated: z.number(), skipped: z.number(), errors: z.array(z.object({ row: z.number(), error: z.string() })) });
export type ImportResult = z.infer<typeof importResultSchema>;

export const summarySchema = z.object({
  contacts: z.number(),
  organisations: z.number(),
  missing_consent: z.number(),
  missing_address: z.number(),
  opted_out: z.number(),
  pending_approval: z.number(),
  unhandled_replies: z.number(),
  broadcasts_30d: z.number(),
  delivery_rate_30d: z.number(),
  daily: z.array(z.object({ day: z.string(), sent: z.number(), failed: z.number() })),
});
export type Summary = z.infer<typeof summarySchema>;
