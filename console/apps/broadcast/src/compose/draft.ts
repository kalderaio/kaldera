import type { Broadcast, BroadcastInput, Cap, Template, VariantInput } from "../api/schemas";
import { emptyVariant } from "../model/template";

export const stripVariant = (v: VariantInput): VariantInput => ({
  language: v.language,
  email_subject: v.email_subject,
  email_body: v.email_body,
  whatsapp_body: v.whatsapp_body,
  sms_body: v.sms_body,
  telegram_body: v.telegram_body,
});

export const emptyCap = (): Cap => ({ event: "", severity: "moderate", urgency: "expected", certainty: "observed", area: "", expires: null, instruction: "" });

export function blankDraft(tz: string): BroadcastInput {
  return {
    title: "",
    priority: "routine",
    cap: null,
    audience: { groups: [], organisations: [], contacts: [], exclude: [] },
    channels: [],
    fallback_sms: false,
    template_id: null,
    language_mode: "auto",
    content: [{ ...emptyVariant("id") }],
    variables: {},
    request_ack: false,
    scheduled_at: null,
    timezone: tz,
  };
}

export function fromBroadcast(b: Broadcast): BroadcastInput {
  return {
    title: b.title,
    priority: b.priority,
    cap: b.cap,
    audience: b.audience,
    channels: b.channels,
    fallback_sms: b.fallback_sms,
    template_id: b.template_id,
    language_mode: b.language_mode,
    content: b.content.map((v) => ({ ...emptyVariant(v.language), ...stripVariant(v) })),
    variables: b.variables,
    request_ack: b.request_ack,
    scheduled_at: b.scheduled_at,
    timezone: b.timezone,
  };
}

/** Takes a template's wording, priority and the channels it was written for. */
export function applyTemplate(d: BroadcastInput, tpl: Template): BroadcastInput {
  const channels = d.channels.length ? d.channels : (["whatsapp", "sms", "email", "telegram"] as const).filter((c) => tpl.variants.some((v) => (c === "email" ? v.email_body : v[`${c}_body`]).trim()) && c !== "telegram");
  return {
    ...d,
    title: d.title || tpl.display_name,
    template_id: tpl.id,
    priority: tpl.priority,
    channels: [...channels],
    content: tpl.variants.map((v) => ({ ...emptyVariant(v.language), ...stripVariant(v) })),
    request_ack: d.request_ack || tpl.priority === "warning" || tpl.priority === "emergency",
  };
}

/** What is saved: languages with nothing written yet are left out. */
export function toInput(d: BroadcastInput): BroadcastInput {
  return { ...d, title: d.title.trim(), content: d.content.filter((v) => v.email_body.trim() || v.whatsapp_body.trim() || v.sms_body.trim() || v.telegram_body.trim()) };
}
