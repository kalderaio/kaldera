/** An assistant draft's fields over a new broadcast: known keys of the right type only. The audience stays the person's choice. */
import { CHANNEL_KINDS, LANGUAGES, PRIORITIES, TIMEZONES, type BroadcastInput, type Cap, type ChannelKind, type Language, type Variant } from "../api/schemas";
import { emptyVariant } from "../model/template";
import { emptyCap } from "./draft";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const timeOrNull = (v: unknown) => (v === null ? null : typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);
const idOrNull = (v: unknown) => (v === null ? null : typeof v === "string" && v ? v : undefined);

const VARIANT_TEXT = ["whatsapp_body", "sms_body", "telegram_body", "email_subject", "email_body"] as const;

function content(v: unknown): Variant[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<Language>();
  const out: Variant[] = [];
  for (const x of v) {
    const language = isRec(x) ? oneOf(LANGUAGES, x.language) : undefined;
    if (!isRec(x) || !language || seen.has(language)) continue;
    seen.add(language);
    const variant = emptyVariant(language);
    for (const k of VARIANT_TEXT) variant[k] = text(x[k]) ?? "";
    out.push(variant);
  }
  return out.length ? out : undefined;
}

function cap(v: unknown): Cap | null | undefined {
  if (v === null) return null;
  if (!isRec(v)) return undefined;
  const c = emptyCap();
  return {
    event: text(v.event) ?? c.event,
    severity: oneOf(["extreme", "severe", "moderate", "minor", "unknown"] as const, v.severity) ?? c.severity,
    urgency: oneOf(["immediate", "expected", "future", "past", "unknown"] as const, v.urgency) ?? c.urgency,
    certainty: oneOf(["observed", "likely", "possible", "unlikely", "unknown"] as const, v.certainty) ?? c.certainty,
    area: text(v.area) ?? c.area,
    expires: timeOrNull(v.expires) ?? c.expires,
    instruction: text(v.instruction) ?? c.instruction,
  };
}

function variables(v: unknown): Record<string, string> | undefined {
  if (!isRec(v)) return undefined;
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
}

export function fromAssistantDraft(fields: Rec, base: BroadcastInput): BroadcastInput {
  const channels = Array.isArray(fields.channels) ? [...new Set(fields.channels.map((c) => oneOf(CHANNEL_KINDS, c)).filter((c): c is ChannelKind => !!c))] : undefined;
  const picked: Partial<BroadcastInput> = {
    title: text(fields.title),
    priority: oneOf(PRIORITIES, fields.priority),
    channels,
    language_mode: oneOf(["auto", "id", "en"] as const, fields.language_mode),
    content: content(fields.content),
    template_id: idOrNull(fields.template_id),
    variables: variables(fields.variables),
    cap: cap(fields.cap),
    fallback_sms: bool(fields.fallback_sms),
    request_ack: bool(fields.request_ack),
    timezone: oneOf(TIMEZONES, fields.timezone),
    scheduled_at: timeOrNull(fields.scheduled_at),
  };
  const out = { ...base };
  for (const [k, v] of Object.entries(picked)) if (v !== undefined) (out as Rec)[k] = v;
  return out;
}
