/**
 * P takeoff angles in a flat layered model, as the locator's layers give it (each layer from its top down to the
 * next one's, the first also upwards, depths in km below sea level). The first arrival wins: the direct ray, or a
 * head wave along a faster layer below the source.
 */

export type ModelLayer = { top_km: number; vp_km_s: number };

export type Ray = {
  /** Degrees from the downward vertical: below 90 leaves downwards, above 90 upwards. */
  takeoff: number;
  timeS: number;
  kind: "direct" | "head";
};

type Leg = { h: number; v: number };

function sorted(layers: ModelLayer[]): ModelLayer[] {
  return [...layers].filter((l) => l.vp_km_s > 0).sort((a, b) => a.top_km - b.top_km);
}

/** The velocity at depth z (the layer below an interface). */
export function velocityAt(layers: ModelLayer[], z: number): number {
  const ls = sorted(layers);
  let v = ls[0]?.vp_km_s ?? 0;
  for (const l of ls) if (l.top_km <= z) v = l.vp_km_s;
  return v;
}

/** The layers' pieces between depths z1 < z2. */
function legs(ls: ModelLayer[], z1: number, z2: number): Leg[] {
  const out: Leg[] = [];
  if (z2 <= z1) return out;
  const cuts = [z1, ...ls.map((l) => l.top_km).filter((z) => z > z1 && z < z2), z2];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const h = cuts[i + 1]! - cuts[i]!;
    if (h > 1e-9) out.push({ h, v: velocityAt(ls, (cuts[i]! + cuts[i + 1]!) / 2) });
  }
  return out;
}

const distance = (ls: Leg[], p: number) => ls.reduce((s, l) => s + (l.h * p * l.v) / Math.sqrt(1 - p * p * l.v * l.v), 0);
const time = (ls: Leg[], p: number) => ls.reduce((s, l) => s + l.h / (l.v * Math.sqrt(1 - p * p * l.v * l.v)), 0);
const vertical = (ls: Leg[], p: number) => ls.reduce((s, l) => s + (l.h * Math.sqrt(Math.max(0, 1 - p * p * l.v * l.v))) / l.v, 0);

/**
 * The first-arriving P ray from a source at `sourceKm` to a receiver at `receiverKm` (negative above sea level),
 * `distanceKm` apart horizontally. Null for an empty model.
 */
export function takeoffAngle(layers: ModelLayer[], sourceKm: number, receiverKm: number, distanceKm: number): Ray | null {
  const ls = sorted(layers);
  if (ls.length === 0) return null;
  const vs = velocityAt(ls, sourceKm);
  const up = receiverKm <= sourceKm;
  const between = up ? legs(ls, receiverKm, sourceKm) : legs(ls, sourceKm, receiverKm);
  const rays: Ray[] = [];
  if (between.length === 0) {
    rays.push({ takeoff: 90, timeS: distanceKm / vs, kind: "direct" });
  } else {
    const vmax = Math.max(...between.map((l) => l.v));
    let lo = 0;
    let hi = (1 - 1e-12) / vmax;
    if (distanceKm <= 0) hi = 0;
    for (let i = 0; i < 80 && hi > 0; i++) {
      const mid = (lo + hi) / 2;
      if (distance(between, mid) < distanceKm) lo = mid;
      else hi = mid;
    }
    const p = (lo + hi) / 2;
    const ang = (Math.asin(Math.min(1, p * vs)) * 180) / Math.PI;
    rays.push({ takeoff: up ? 180 - ang : ang, timeS: time(between, p) + Math.max(0, distanceKm - distance(between, p)) / vmax, kind: "direct" });
  }
  // Head waves along the top of each faster layer below both ends.
  const deepest = Math.max(sourceKm, receiverKm);
  for (const l of ls) {
    if (l.top_km <= deepest) continue;
    const down = legs(ls, sourceKm, l.top_km);
    const back = legs(ls, receiverKm, l.top_km);
    const vAbove = Math.max(...down.map((x) => x.v), ...back.map((x) => x.v));
    if (!(l.vp_km_s > vAbove)) continue;
    const p = 1 / l.vp_km_s;
    const xmin = distance(down, p) + distance(back, p);
    if (distanceKm < xmin) continue;
    rays.push({ takeoff: (Math.asin(Math.min(1, vs * p)) * 180) / Math.PI, timeS: distanceKm * p + vertical(down, p) + vertical(back, p), kind: "head" });
  }
  return rays.reduce((a, b) => (b.timeS < a.timeS ? b : a));
}
