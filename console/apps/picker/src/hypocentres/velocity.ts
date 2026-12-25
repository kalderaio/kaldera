/** A volcano's velocity model as step data for a velocity–depth profile. */
import type { LayeredModel, Volcano } from "../api";

export type VelocityModel = LayeredModel & { uniform: boolean };

export type Step = { top: number; bottom: number; vp: number; vs: number; vpVs: number };

export function vsOf(vp: number, vpVs: number): number {
  return vpVs > 0 ? vp / vpVs : 0;
}

/** The layered model from the volcano's location settings, else its uniform half-space, else null. */
export function velocityModel(v: Volcano | null | undefined, uniformName = "homogeneous"): VelocityModel | null {
  const loc = v?.location;
  const m = loc?.model ?? loc?.velocity_model;
  if (m?.layers.length) return { ...m, uniform: false };
  if (loc?.vp_km_s && loc.vp_vs) return { name: uniformName, version: 1, layers: [{ top_km: -((loc.summit?.elevation_m ?? 0) / 1000), vp_km_s: loc.vp_km_s, vp_vs: loc.vp_vs }], calibrated: false, uniform: true };
  return null;
}

/** Where the profile ends: the volcano's search depth, else a little below the deepest layer top (at least 5 km). */
export function profileBottom(layers: LayeredModel["layers"], maxDepthKm?: number | null): number {
  const tops = layers.map((l) => l.top_km);
  const deepest = tops.length ? Math.max(...tops) : 0;
  const shallowest = tops.length ? Math.min(...tops) : 0;
  const below = Math.max(deepest + Math.max(2, (deepest - shallowest) * 0.25), 5);
  return maxDepthKm != null && maxDepthKm > deepest ? maxDepthKm : below;
}

/** Layers sorted by depth, each down to the next one's top, the last down to `bottom`. */
export function profileSteps(layers: LayeredModel["layers"], bottom: number): Step[] {
  const sorted = [...layers].sort((a, b) => a.top_km - b.top_km);
  return sorted.map((l, i) => ({ top: l.top_km, bottom: sorted[i + 1]?.top_km ?? Math.max(bottom, l.top_km), vp: l.vp_km_s, vs: vsOf(l.vp_km_s, l.vp_vs), vpVs: l.vp_vs }));
}

/** A step line through the layers as [velocity, depth] vertices: down each layer, across at each interface. */
export function stepLine(steps: Step[], key: "vp" | "vs"): [number, number][] {
  const out: [number, number][] = [];
  for (const s of steps) out.push([s[key], s.top], [s[key], s.bottom]);
  return out;
}
