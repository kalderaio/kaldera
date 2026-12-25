/**
 * Hypocentre geometry: km east and north of the summit (equirectangular, exact to a few metres over a
 * volcano's network); depth in km below sea level (negative above it).
 */

export type GeoPoint = { latitude: number; longitude: number; elevation_m?: number };
export type Km = { x: number; y: number };

const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON_EQ = 111.32;

/** Kilometres east (x) and north (y) of the origin. */
export function toKm(p: { latitude: number; longitude: number }, origin: { latitude: number; longitude: number }): Km {
  const cos = Math.cos((origin.latitude * Math.PI) / 180);
  return { x: (p.longitude - origin.longitude) * KM_PER_DEG_LON_EQ * cos, y: (p.latitude - origin.latitude) * KM_PER_DEG_LAT };
}

/** A "nice" tick step for a span, so an axis has about `target` ticks. */
export function niceStep(span: number, target = 5): number {
  if (!(span > 0)) return 1;
  const raw = span / target;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
}

export function ticks(lo: number, hi: number, target = 5): number[] {
  const step = niceStep(hi - lo, target);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/**
 * The depth axis (km below sea level, growing downwards): from above the summit to below the deepest event, at
 * least 5 km deep, with round ends.
 */
export function depthRange(depths: number[], summitKm: number): [number, number] {
  const top = -Math.max(0, summitKm) - 0.2;
  const deepest = depths.length ? Math.max(...depths) : 0;
  const bottom = Math.max(5, deepest + 0.5);
  const step = niceStep(bottom - top);
  return [Math.floor(top / step) * step, Math.ceil(bottom / step) * step];
}

/** Marker radius in pixels for a magnitude: small events stay visible, large ones stand out (area ∝ 2^M). */
export function markerRadius(magnitude: number | null, scale = 1): number {
  if (magnitude === null || !Number.isFinite(magnitude)) return 3 * scale;
  return Math.max(2.5, Math.min(14, 3.2 * Math.pow(2, magnitude / 2))) * scale;
}

/** Opacity by age within [start, end]: the newest events are solid, the oldest faint but visible. */
export function ageOpacity(t: number, start: number, end: number): number {
  if (!(end > start)) return 1;
  const f = Math.max(0, Math.min(1, (t - start) / (end - start)));
  return 0.25 + 0.75 * f;
}

/** The extent [min, max] of values with a margin, never empty. */
export function extent(values: number[], margin: number, minSpan = 1): [number, number] {
  if (!values.length) return [-minSpan / 2, minSpan / 2];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < minSpan) {
    const c = (hi + lo) / 2;
    lo = c - minSpan / 2;
    hi = c + minSpan / 2;
  }
  return [lo - margin, hi + margin];
}
