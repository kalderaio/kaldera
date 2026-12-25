/** When the classifier's suggestion is shown, which of its measures an analyst sees first, and magnitudes in order. */
import { RESERVED_TYPE, type CatalogEvent, type Classification, type MagnitudeEntry } from "../api";

export type SuggestionState = "none" | "differs" | "matches";

/** "differs" (offer it) when the suggestion is another type or the event is still untyped; "matches" when they agree. */
export function suggestionState(type: string, c: Classification | null | undefined): SuggestionState {
  if (!c || !c.suggested_type) return "none";
  if (!type || type === RESERVED_TYPE) return "differs";
  return c.suggested_type === type ? "matches" : "differs";
}

export function suggestionDiffers(e: Pick<CatalogEvent, "type" | "classification">): boolean {
  return suggestionState(e.type, e.classification) === "differs";
}

export type FeatureKind = "fi" | "peak" | "centroid" | "duration" | "kurtosis" | "rise" | "decay" | "sPhase" | "stations";

/** Known measures by the names a classifier may give them; the first four kinds are the ones an analyst reads first. */
const KINDS: { kind: FeatureKind; names: string[] }[] = [
  { kind: "fi", names: ["frequency_index", "fi"] },
  { kind: "peak", names: ["peak_frequency_hz", "peak_hz", "peak_frequency"] },
  { kind: "duration", names: ["duration_s", "duration"] },
  { kind: "kurtosis", names: ["kurtosis", "impulsiveness"] },
  { kind: "rise", names: ["rise_time_s", "rise_time", "envelope_rise_s"] },
  { kind: "centroid", names: ["centroid_frequency_hz", "centroid_hz", "centroid_frequency"] },
  { kind: "decay", names: ["decay", "decay_s", "decay_rate"] },
  { kind: "sPhase", names: ["s_phase", "has_s", "s_picked"] },
  { kind: "stations", names: ["stations", "station_count", "n_stations"] },
];

export type Feature = { name: string; kind: FeatureKind | null; value: number };

function kindOf(name: string): FeatureKind | null {
  const n = name.toLowerCase();
  return KINDS.find((k) => k.names.includes(n))?.kind ?? null;
}

/** Every measure, known kinds first in their order, then the rest by name. */
export function allFeatures(features: Record<string, number>): Feature[] {
  const rank = (k: FeatureKind | null) => (k ? KINDS.findIndex((x) => x.kind === k) : KINDS.length);
  return Object.entries(features)
    .filter(([, v]) => Number.isFinite(v))
    .map(([name, value]) => ({ name, kind: kindOf(name), value }))
    .sort((a, b) => rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name));
}

/** The few measures that matter most: Frequency Index, peak frequency, duration and one sign of the onset's sharpness. */
export function keyFeatures(features: Record<string, number>, max = 4): Feature[] {
  const all = allFeatures(features);
  const out: Feature[] = [];
  for (const kind of ["fi", "peak", "duration"] as const) {
    const f = all.find((x) => x.kind === kind);
    if (f) out.push(f);
  }
  const onset = all.find((x) => x.kind === "kurtosis") ?? all.find((x) => x.kind === "rise");
  if (onset) out.push(onset);
  for (const f of all) if (out.length < max && f.kind && !out.includes(f)) out.push(f);
  return out.slice(0, max);
}

/** Every magnitude, the preferred one first, then by the volcano's order, then by type. */
export function orderedMagnitudes(e: Pick<CatalogEvent, "magnitude" | "magnitude_type" | "magnitude_method" | "magnitudes"> & { magnitude_origin_id?: string }, order: string[] = []): (MagnitudeEntry & { preferred: boolean })[] {
  const list: MagnitudeEntry[] = [...e.magnitudes];
  if (e.magnitude != null && !list.some((m) => m.type === (e.magnitude_type || "ML"))) {
    list.push({ type: e.magnitude_type || "ML", value: e.magnitude, method: e.magnitude_method, station_count: 0, uncertainty: null, evaluation_mode: "automatic", origin_id: e.magnitude_origin_id ?? "" });
  }
  const pref = e.magnitude != null ? e.magnitude_type || "ML" : null;
  const rank = (t: string) => (t === pref ? -1 : order.includes(t) ? order.indexOf(t) : order.length);
  // With several origins a type can come more than once: the preferred is the one on the magnitude's origin.
  const on = e.magnitude_origin_id ?? "";
  const isPref = (m: MagnitudeEntry) => m.type === pref && (!on || !m.origin_id || m.origin_id === on);
  return list.sort((a, b) => rank(a.type) - rank(b.type) || Number(isPref(b)) - Number(isPref(a)) || a.type.localeCompare(b.type)).map((m) => ({ ...m, preferred: isPref(m) }));
}
