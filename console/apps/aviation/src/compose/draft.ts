/** An assistant draft's elements over the composer's first draft: known keys of the right type only. */
import { ACTIVITY, CLOUD_KINDS, DURATION_KINDS, HEIGHT_REFS, HEIGHT_UNITS, MOVEMENTS, type NoticeFields } from "../model/vona";

const CODES = ["green", "yellow", "orange", "red", "unassigned", "nil"] as const;

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const numOrNull = (v: unknown) => (v === null ? null : num(v));
const timeOrNull = (v: unknown) => (v === null ? null : typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);

export function fromDraft(fields: Record<string, unknown>, base: NoticeFields): { fields: NoticeFields; observation_ids: string[] } {
  const picked: Partial<NoticeFields> = {
    volcano: text(fields.volcano),
    volcano_name: text(fields.volcano_name),
    volcano_number: text(fields.volcano_number),
    area: text(fields.area),
    lat: numOrNull(fields.lat),
    lon: numOrNull(fields.lon),
    source_elev_m: numOrNull(fields.source_elev_m),
    source_elev_unit: oneOf(["M", "FT"] as const, fields.source_elev_unit),
    current_code: oneOf(CODES, fields.current_code),
    status_indicator: oneOf(["", "TEST", "EXER"] as const, fields.status_indicator),
    svo: text(fields.svo),
    activity: oneOf(ACTIVITY, fields.activity),
    last_emission_at: timeOrNull(fields.last_emission_at),
    onset_kind: oneOf(["time", "unknown", "nil"] as const, fields.onset_kind),
    onset_at: timeOrNull(fields.onset_at),
    duration_kind: oneOf(DURATION_KINDS, fields.duration_kind),
    duration_value: numOrNull(fields.duration_value),
    cloud_kind: oneOf(CLOUD_KINDS, fields.cloud_kind),
    cloud_height_m: numOrNull(fields.cloud_height_m),
    cloud_unit: oneOf(HEIGHT_UNITS, fields.cloud_unit),
    cloud_ref: oneOf(HEIGHT_REFS, fields.cloud_ref),
    cloud_above: typeof fields.cloud_above === "boolean" ? fields.cloud_above : undefined,
    height_source: text(fields.height_source),
    movement: oneOf(MOVEMENTS, fields.movement),
    contacts: text(fields.contacts),
    remarks: text(fields.remarks),
    next_kind: oneOf(["conditional", "by"] as const, fields.next_kind),
    next_at: timeOrNull(fields.next_at),
  };
  const out = { ...base };
  for (const [k, v] of Object.entries(picked)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  const ids = Array.isArray(fields.observation_ids) ? fields.observation_ids.filter((x): x is string => typeof x === "string") : [];
  return { fields: out, observation_ids: ids };
}
