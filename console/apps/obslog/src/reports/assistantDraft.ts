/** An assistant draft's fields for a periodic report: what to start, then the text. Known keys of the right type only. */
import { zonedDate } from "@openkaldera/app-assessment/period";
import { REPORT_KINDS, type ReportKind } from "../api/schemas";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ReportStart = { kind?: ReportKind; date?: string; slot?: number };

export function startFromDraft(fields: Record<string, unknown>, tz: string): ReportStart {
  const out: ReportStart = {};
  const kind = REPORT_KINDS.find((k) => k === fields.kind);
  if (kind) out.kind = kind;
  const at = fields.period_start;
  if (typeof at === "string" && DATE.test(at)) out.date = at;
  else if (typeof at === "string" && Number.isFinite(Date.parse(at))) out.date = zonedDate(Date.parse(at), tz);
  if (typeof fields.slot === "number" && [0, 1, 2, 3].includes(fields.slot)) out.slot = fields.slot;
  return out;
}

export function textFromDraft(fields: Record<string, unknown>): { narrative?: string; recommendations?: string; texts?: Record<string, string> } {
  const texts = fields.texts && typeof fields.texts === "object" ? Object.entries(fields.texts).filter((e): e is [string, string] => typeof e[1] === "string") : [];
  return {
    ...(texts.length ? { texts: Object.fromEntries(texts) } : {}),
    ...(typeof fields.narrative === "string" ? { narrative: fields.narrative } : {}),
    ...(typeof fields.recommendations === "string" ? { recommendations: fields.recommendations } : {}),
  };
}
