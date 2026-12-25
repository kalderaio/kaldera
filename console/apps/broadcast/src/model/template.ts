import type { ChannelKind, Contact, Language, Variant, VariantInput } from "../api/schemas";

/** Filled from each contact; every other {{variable}} is filled once for the whole broadcast. */
export const CONTACT_VARIABLES = ["name", "first_name", "organisation", "role", "region"] as const;
/** Variables the composer is offered, with the observatory's usual ones first. */
export const BROADCAST_VARIABLES = ["level", "volcano", "area", "date", "time", "distance_km", "road", "venue", "link"] as const;

/** Plausible values for previews before the real ones are typed. */
export const SAMPLE_VALUES: Record<string, string> = {
  level: "Level III (Siaga)",
  volcano: "Gunung Contoh",
  area: "Village 1",
  date: "1 Des",
  time: "14.00 WIB",
  distance_km: "5",
  road: "Village 1 – Village 3",
  venue: "Balai Desa 1",
  link: "https://example.org/info",
};

const VAR = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;

export function variablesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(VAR)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

export function variantTexts(v: VariantInput, channels?: ChannelKind[]): string[] {
  const all: Record<ChannelKind, string[]> = {
    email: [v.email_subject, v.email_body],
    whatsapp: [v.whatsapp_body],
    sms: [v.sms_body],
    telegram: [v.telegram_body],
  };
  return (channels ?? (Object.keys(all) as ChannelKind[])).flatMap((c) => all[c]);
}

/** Every variable used in any variant, contact variables first. */
export function templateVariables(variants: VariantInput[], channels?: ChannelKind[]): string[] {
  const set = new Set(variants.flatMap((v) => variantTexts(v, channels).flatMap(variablesIn)));
  return [...set].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
const rank = (v: string) => ((CONTACT_VARIABLES as readonly string[]).includes(v) ? 0 : 1);

export const broadcastVariables = (variants: VariantInput[], channels?: ChannelKind[]) =>
  templateVariables(variants, channels).filter((v) => !(CONTACT_VARIABLES as readonly string[]).includes(v));

export function contactValues(c: Pick<Contact, "display_name" | "organisation_name" | "role" | "region"> | null): Record<string, string> {
  if (!c) return {};
  return { name: c.display_name, first_name: c.display_name.split(/\s+/)[0] ?? "", organisation: c.organisation_name, role: c.role, region: c.region };
}

/** Fills {{variables}}; a missing value stays visible as [variable] so a preview shows the gap. */
export function render(text: string, values: Record<string, string>): string {
  return text.replace(VAR, (_, k: string) => (values[k]?.trim() ? values[k]! : `[${k}]`));
}

/** The body a channel sends from a variant. */
export function bodyFor(v: VariantInput, channel: ChannelKind): string {
  return channel === "email" ? v.email_body : channel === "whatsapp" ? v.whatsapp_body : channel === "sms" ? v.sms_body : v.telegram_body;
}

export function hasChannel(v: VariantInput, channel: ChannelKind): boolean {
  return channel === "email" ? !!(v.email_subject.trim() && v.email_body.trim()) : !!bodyFor(v, channel).trim();
}

/** The variant for a contact: the forced language, else the contact's own, else the first written. */
export function pickVariant<T extends { language: Language }>(variants: T[], mode: "auto" | Language, contactLanguage: Language): T | undefined {
  const want = mode === "auto" ? contactLanguage : mode;
  return variants.find((v) => v.language === want) ?? variants[0];
}

export const emptyVariant = (language: Language): Variant => ({
  language,
  email_subject: "",
  email_body: "",
  whatsapp_body: "",
  whatsapp_approval: "not_submitted",
  whatsapp_reason: "",
  sms_body: "",
  telegram_body: "",
});

// GSM 03.38 basic set and its extension table (each extension character counts twice).
const GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";

export type SmsCount = { encoding: "gsm7" | "ucs2"; units: number; segments: number; perSegment: number; remaining: number };

/** Characters and segments of an SMS: 160/153 in GSM-7, 70/67 when any character needs UCS-2. */
export function smsCount(text: string): SmsCount {
  let units = 0;
  let gsm = true;
  for (const ch of text) {
    if (GSM.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (!gsm) units = [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const segments = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  const perSegment = segments > 1 ? multi : single;
  const remaining = segments === 0 ? single : segments * perSegment - units;
  return { encoding: gsm ? "gsm7" : "ucs2", units, segments, perSegment, remaining };
}

/** WhatsApp template bodies are limited to 1024 characters. */
export const WHATSAPP_LIMIT = 1024;
export const TELEGRAM_LIMIT = 4096;
