/** The analysis window shared by every page: a preset ending now, or two calendar days (UTC). */

export const PRESETS = ["30d", "90d", "180d", "1y", "2y", "3y"] as const;
export type Preset = (typeof PRESETS)[number];
export const DEFAULT_PRESET: Preset = "90d";
export const PRESET_DAYS: Record<Preset, number> = { "30d": 30, "90d": 90, "180d": 180, "1y": 365, "2y": 730, "3y": 1095 };

const DAY = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type Range = { preset: Preset | null; from: string; to: string };

/** "to" of a preset is the current hour, so the window (and every query keyed by it) stays put for an hour. */
export function presetRange(p: Preset, now: number): Range {
  const to = Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000;
  return { preset: p, from: new Date(to - PRESET_DAYS[p] * DAY).toISOString(), to: new Date(to).toISOString() };
}

/** From URL parameters: range=<preset>, or from and to as YYYY-MM-DD (to inclusive). Anything else: the default. */
export function parseRange(params: URLSearchParams, now: number): Range {
  const p = params.get("range");
  if (p && (PRESETS as readonly string[]).includes(p)) return presetRange(p as Preset, now);
  const f = params.get("from");
  const t = params.get("to");
  if (f && t && DAY_RE.test(f) && DAY_RE.test(t)) {
    const from = Date.parse(`${f}T00:00:00Z`);
    const to = Date.parse(`${t}T00:00:00Z`) + DAY;
    if (Number.isFinite(from) && Number.isFinite(to) && to - from >= 7 * DAY && to <= now + DAY) return { preset: null, from: new Date(from).toISOString(), to: new Date(Math.min(to, now)).toISOString() };
  }
  return presetRange(DEFAULT_PRESET, now);
}

/** URL parameters for a range: the inverse of parseRange. */
export function rangeParams(r: { preset: Preset } | { from: number; to: number }): Record<string, string> {
  if ("preset" in r) return { range: r.preset, from: "", to: "" };
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { range: "", from: day(r.from), to: day(r.to - 1) };
}

export const spanDays = (r: { from: string; to: string }) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / DAY);
