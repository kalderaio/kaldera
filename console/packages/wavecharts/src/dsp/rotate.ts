/**
 * Horizontal components to north and east from their azimuths, and north and east to radial and transverse for a
 * back-azimuth (ObsPy's rotate_ne_rt: radial positive away from the source, transverse 90° clockwise from it).
 */

const rad = Math.PI / 180;

/** Two horizontals with azimuths (degrees from north) as north and east; null when they are nearly parallel. */
export function horizontalsToNe(h1: ArrayLike<number>, h2: ArrayLike<number>, az1: number, az2: number): [Float64Array, Float64Array] | null {
  const det = Math.sin((az2 - az1) * rad);
  if (Math.abs(det) < 0.1) return null;
  const c1 = Math.cos(az1 * rad);
  const s1 = Math.sin(az1 * rad);
  const c2 = Math.cos(az2 * rad);
  const s2 = Math.sin(az2 * rad);
  const n = Math.min(h1.length, h2.length);
  const north = new Float64Array(n);
  const east = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    north[i] = (h1[i]! * s2 - h2[i]! * s1) / det;
    east[i] = (h2[i]! * c1 - h1[i]! * c2) / det;
  }
  return [north, east];
}

export function neToRt(north: ArrayLike<number>, east: ArrayLike<number>, backAzimuth: number): [Float64Array, Float64Array] {
  const c = Math.cos(backAzimuth * rad);
  const s = Math.sin(backAzimuth * rad);
  const n = Math.min(north.length, east.length);
  const r = new Float64Array(n);
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = -east[i]! * s - north[i]! * c;
    t[i] = -east[i]! * c + north[i]! * s;
  }
  return [r, t];
}

/** Degrees clockwise from north at (lat1, lon1) towards (lat2, lon2), on a sphere. */
export function azimuthTo(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * rad;
  const p2 = lat2 * rad;
  const dl = (lon2 - lon1) * rad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / rad) % 360 + 360) % 360;
}

/** Great-circle distance in km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * rad;
  const p2 = lat2 * rad;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
