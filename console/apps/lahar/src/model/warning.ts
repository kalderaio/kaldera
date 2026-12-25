import type { BroadcastTemplate, DraftInput } from "../api/broadcast";
import type { AlarmState, DownstreamPoint, FlowEvent } from "../api/schemas";

const text = (t: BroadcastTemplate) => t.variants.map((v) => [v.email_subject, v.email_body, v.whatsapp_body, v.sms_body, v.telegram_body].join(" ")).join(" ");

/**
 * The template a lahar warning starts from: the river's chosen one if Broadcast still has it approved, else the
 * first approved template that speaks of lahars, else an approved evacuation template.
 */
export function pickTemplate(templates: BroadcastTemplate[], configured: string | null): BroadcastTemplate | null {
  const approved = templates.filter((t) => t.status === "approved");
  return (
    approved.find((t) => t.id === configured) ??
    approved.find((t) => /lahar/i.test(`${t.display_name} ${t.purpose} ${text(t)}`)) ??
    approved.find((t) => t.purpose === "evacuation") ??
    null
  );
}

const templateVariables = (t: BroadcastTemplate) => [...new Set([...t.variables, ...[...text(t).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]!)])];

export type WarningContext = {
  river: string;
  volcano: string;
  state: AlarmState;
  area: string;
  points: DownstreamPoint[];
  event: FlowEvent | null;
  groups: string[];
  now: Date;
  timeZone: string;
  title: string;
  instruction: string;
};

const CHANNELS = ["whatsapp", "sms", "email", "telegram"] as const;

/** A Broadcast draft from a template and what the lahar app knows: the area, the places downstream, the times. */
export function buildDraft(t: BroadcastTemplate, c: WarningContext): DraftInput {
  const date = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: c.timeZone }).format(c.now);
  const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: c.timeZone }).format(c.now);
  const crossings = c.points.filter((p) => p.kind === "bridge" || p.kind === "road").map((p) => p.display_name);
  const villages = c.points.filter((p) => p.kind === "village").map((p) => p.display_name);
  const known: Record<string, string> = {
    area: c.area,
    region: villages.join(", ") || c.area,
    road: crossings.join(", ") || c.area,
    river: c.river,
    volcano: c.volcano,
    date,
    time,
  };
  const variables = Object.fromEntries(templateVariables(t).flatMap((v) => (known[v] ? [[v, known[v]!]] : [])));
  const channels = CHANNELS.filter((ch) => t.variants.some((v) => (ch === "email" ? v.email_body : v[`${ch}_body`]).trim()) && ch !== "telegram");
  const urgent = c.state === "flow" || c.state === "warning";
  const priority = c.state === "flow" ? "emergency" : c.state === "warning" ? "warning" : t.priority;
  return {
    title: c.title,
    priority,
    cap: urgent
      ? {
          event: "Lahar",
          severity: c.state === "flow" ? "severe" : "moderate",
          urgency: c.state === "flow" ? "immediate" : "expected",
          certainty: c.state === "flow" ? "observed" : "likely",
          area: c.area,
          expires: null,
          instruction: c.instruction,
        }
      : null,
    audience: { groups: c.groups, organisations: [], contacts: [], exclude: [] },
    channels: [...channels],
    fallback_sms: urgent,
    template_id: t.id,
    language_mode: "auto",
    content: t.variants.map((v) => ({ language: v.language, email_subject: v.email_subject, email_body: v.email_body, whatsapp_body: v.whatsapp_body, sms_body: v.sms_body, telegram_body: v.telegram_body })),
    variables,
    request_ack: urgent,
    scheduled_at: null,
  };
}
