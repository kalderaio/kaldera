/**
 * Interactive location: the picks a trial sends (on, off, weighted), whether they differ from the saved event,
 * the solutions compared (the preferred, the locator's automatic and the trial's), and each pick's takeoff angle in
 * the chosen model.
 */
import { netStaOf, takeoffAngle, type ModelLayer, type PhasePick } from "@openkaldera/wavecharts";
import { chooseOrigin, HOMOGENEOUS_MODEL, type CatalogEvent, type LocateRequest, type Origin, type StationPosition, type Volcano } from "../../api";

export const WEIGHTS = [0, 0.25, 0.5, 1, 2, 4] as const;

export const pickKey = (sid: string, phase: string) => `${sid}|${phase}`;

export type TrialRow = { key: string; sid: string; station: string; phase: "P" | "S"; time: number; uncertainty: number | null };

/** The P and S picks, earliest first, one per stream and phase, with the saved pick's uncertainty. */
export function trialRows(picks: PhasePick[], event: CatalogEvent | null): TrialRow[] {
  const saved = new Map((event?.picks ?? []).map((p) => [pickKey(p.sid, p.phase), p.uncertainty_s ?? null]));
  const seen = new Set<string>();
  const out: TrialRow[] = [];
  for (const p of [...picks].sort((a, b) => a.time - b.time)) {
    if (p.phase !== "P" && p.phase !== "S") continue;
    const key = pickKey(p.sid, p.phase);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, sid: p.sid, station: netStaOf(p.sid), phase: p.phase, time: p.time, uncertainty: saved.get(key) ?? null });
  }
  return out;
}

/** Whether the picks on the seismogram differ from the saved event's (a trial of them cannot be saved yet). */
export function picksDirty(picks: PhasePick[], event: CatalogEvent | null): boolean {
  if (!event) return true;
  const a = picks.filter((p) => p.phase === "P" || p.phase === "S").map((p) => `${pickKey(p.sid, p.phase)}|${Math.round(p.time)}`).sort();
  const b = event.picks.filter((p) => p.phase === "P" || p.phase === "S").map((p) => `${pickKey(p.sid, p.phase)}|${Math.round(Date.parse(p.time))}`).sort();
  return a.length !== b.length || a.some((x, i) => x !== b[i]);
}

/** The weight one step up or down the ladder from w. */
export function stepWeight(w: number, dir: 1 | -1): number {
  const up = WEIGHTS.find((x) => x > w + 1e-9);
  const down = [...WEIGHTS].reverse().find((x) => x < w - 1e-9);
  return (dir > 0 ? up : down) ?? w;
}

export function trialRequest(rows: TrialRow[], weights: Record<string, number>, model: string | null, depthKm: number | null): LocateRequest {
  return {
    picks: rows.map((r) => ({ sid: r.sid, phase: r.phase, time: new Date(r.time).toISOString(), uncertainty_s: r.uncertainty, weight: weights[r.key] ?? 1 })),
    model,
    depth_km: depthKm,
  };
}

/** The locator's absolute origin: the best automatic one that is not a relocation. */
export function automaticOrigin(event: CatalogEvent | null, preference: string[]): Origin | null {
  const auto = (event?.origins ?? []).filter((o) => o.evaluation_mode !== "manual");
  return chooseOrigin(auto, "absolute", preference);
}

export function residualsOf(o: { arrivals: { sid: string; phase: string; residual_s: number | null; weight: number | null }[] } | null): Map<string, { residual: number; used: boolean }> {
  const m = new Map<string, { residual: number; used: boolean }>();
  for (const a of o?.arrivals ?? []) if (a.residual_s !== null) m.set(pickKey(a.sid, a.phase), { residual: a.residual_s, used: (a.weight ?? 0) > 0 });
  return m;
}

/** The layers of a model of the volcano by name (its own when null), as P or S velocities; empty for the half-space. */
export function layersOf(v: Volcano | null, name: string | null, phase: "P" | "S"): ModelLayer[] {
  const loc = v?.location;
  const models = [loc?.model, ...(loc?.models ?? [])].filter((m) => !!m?.layers.length);
  if (name === HOMOGENEOUS_MODEL || (!name && !models.length)) {
    const vp = loc?.vp_km_s ?? 0;
    if (!vp) return [];
    return [{ top_km: -10, vp_km_s: phase === "P" ? vp : vp / (loc?.vp_vs ?? 1.73) }];
  }
  const m = (name ? models.find((x) => x!.name === name) : models[0]) ?? models[0];
  return (m?.layers ?? []).map((l) => ({ top_km: l.top_km, vp_km_s: phase === "P" ? l.vp_km_s : l.vp_km_s / (l.vp_vs || 1.73) }));
}

/** The takeoff angle (degrees from down) from a source at depthKm to a station, epicentralKm away. */
export function takeoffTo(layers: ModelLayer[], depthKm: number, station: StationPosition | null, epicentralKm: number | null): number | null {
  if (!station || epicentralKm === null || !layers.length) return null;
  return takeoffAngle(layers, depthKm, -station.elevation_m / 1000, epicentralKm)?.takeoff ?? null;
}

/** The half-width along east and along north of a 1-sigma ellipse (semi-axes in km, major axis azimuth from north). */
export function ellipseExtent(major: number, minor: number, azimuthDeg: number): { east: number; north: number } {
  const a = (azimuthDeg * Math.PI) / 180;
  return { east: Math.hypot(major * Math.sin(a), minor * Math.cos(a)), north: Math.hypot(major * Math.cos(a), minor * Math.sin(a)) };
}
