/** An assistant draft's fields for a report: the kind and period to start, then the text and proposed level. Known keys of the right type only. */
import { LEVELS, TEXT_FIELDS, type AssessmentText, type Kind } from "../api/schemas";
import { addDays, zonedDate } from "./period";

const KINDS = ["daily", "weekly", "special"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date in the volcano's zone, from a date or an instant. */
function dateOf(v: unknown, tz: string): string | null {
  if (typeof v !== "string") return null;
  if (DATE.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? zonedDate(t, tz) : null;
}

export function startFromDraft(fields: Record<string, unknown>, tz: string): { kind: Kind; period: { from: string; to: string } } | null {
  const kind = KINDS.find((k) => k === fields.kind);
  const from = dateOf(fields.period_start, tz);
  if (!kind || !from) return null;
  if (kind === "daily") return { kind, period: { from, to: from } };
  if (kind === "weekly") return { kind, period: { from, to: addDays(from, 6) } };
  const end = dateOf(fields.period_end, tz);
  return { kind, period: { from, to: end && end >= from ? end : from } };
}

export function textFromDraft(fields: Record<string, unknown>, base: AssessmentText): AssessmentText {
  const out = { ...base };
  for (const k of TEXT_FIELDS) {
    const v = fields[k];
    if (typeof v === "string") out[k] = v;
  }
  if (fields.level === null || LEVELS.some((l) => l === fields.level)) out.level = fields.level as AssessmentText["level"];
  return out;
}
