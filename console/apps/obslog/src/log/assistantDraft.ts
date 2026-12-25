/** An assistant draft's fields over a new observation: known keys of the right type only, never frames. */
import { ACTIVITY_KINDS, DIRECTIONS, DRIFTS, GLOWS, INTENSITIES, PLUME_COLOURS, SOUNDS, SUMMITS, VISIBILITIES, WEATHERS, type Activity, type EntryInput } from "../api/schemas";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const numOrNull = (v: unknown) => (v === null ? null : num(v));

function activity(v: unknown): Activity[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.flatMap((x): Activity[] => {
    const kind = isRec(x) ? oneOf(ACTIVITY_KINDS, x.kind) : undefined;
    const direction = isRec(x) ? oneOf(DIRECTIONS, x.direction) : undefined;
    if (!isRec(x) || !kind || !direction) return [];
    const count = num(x.count);
    return [{ kind, direction, place: typeof x.place === "string" ? x.place.slice(0, 80) : "", count: count && count >= 1 ? Math.round(count) : 1, runout_m: num(x.runout_m) ?? null }];
  }).slice(0, 30);
}

function plume(v: unknown, base: EntryInput["plume"]): EntryInput["plume"] {
  if (!isRec(v)) return base;
  const observed = typeof v.observed === "boolean" ? v.observed : base.observed;
  const height = numOrNull(v.height_m);
  return {
    observed,
    colour: v.colour === "" ? "" : (oneOf(PLUME_COLOURS, v.colour) ?? base.colour),
    intensity: v.intensity === "" ? "" : (oneOf(INTENSITIES, v.intensity) ?? base.intensity),
    height_m: height === undefined ? base.height_m : height,
    drift: v.drift === "" ? "" : (oneOf(DRIFTS, v.drift) ?? base.drift),
  };
}

/** posts: the post ids the person may choose; a draft's other post is ignored. */
export function entryFromDraft(fields: Rec, base: EntryInput, posts: string[]): EntryInput {
  const sounds = Array.isArray(fields.sounds) ? [...new Set(fields.sounds.map((s) => oneOf(SOUNDS, s)).filter((s): s is (typeof SOUNDS)[number] => !!s))] : undefined;
  const picked: Partial<EntryInput> = {
    post_id: typeof fields.post_id === "string" && posts.includes(fields.post_id) ? fields.post_id : undefined,
    observed_at: typeof fields.observed_at === "string" && Number.isFinite(Date.parse(fields.observed_at)) ? new Date(Date.parse(fields.observed_at)).toISOString() : undefined,
    weather: oneOf(WEATHERS, fields.weather),
    visibility: oneOf(VISIBILITIES, fields.visibility),
    visibility_km: numOrNull(fields.visibility_km),
    summit: oneOf(SUMMITS, fields.summit),
    plume: plume(fields.plume, base.plume),
    incandescence: oneOf(GLOWS, fields.incandescence),
    sounds,
    activity: activity(fields.activity),
    notes: typeof fields.notes === "string" ? fields.notes.slice(0, 2000) : undefined,
  };
  const out = { ...base };
  for (const [k, v] of Object.entries(picked)) if (v !== undefined) (out as Rec)[k] = v;
  return out;
}
