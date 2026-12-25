/**
 * Local geometry around a volcano: metres east and north of an origin (equirectangular, exact to millimetres over
 * a network a few tens of kilometres across, which is all deformation work needs here).
 */

export type LonLat = { lon: number; lat: number };
export type EN = { e: number; n: number };

const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON_EQ = 111_320;

export function toLocal(p: LonLat, origin: LonLat): EN {
  const cos = Math.cos((origin.lat * Math.PI) / 180);
  return { e: (p.lon - origin.lon) * M_PER_DEG_LON_EQ * cos, n: (p.lat - origin.lat) * M_PER_DEG_LAT };
}

export function fromLocal(p: EN, origin: LonLat): LonLat {
  const cos = Math.cos((origin.lat * Math.PI) / 180);
  return { lon: origin.lon + p.e / (M_PER_DEG_LON_EQ * cos), lat: origin.lat + p.n / M_PER_DEG_LAT };
}

export const distance = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);

/** Azimuth from a to b in degrees clockwise from north, 0–360. */
export function azimuth(a: EN, b: EN): number {
  const deg = (Math.atan2(b.e - a.e, b.n - a.n) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** The radial (away from the centre) and tangential (clockwise) parts of a horizontal vector at a point. */
export function radialTangential(v: EN, at: EN, centre: EN): { radial: number; tangential: number } {
  const r = distance(at, centre);
  if (r < 1e-6) return { radial: 0, tangential: 0 };
  const ue = (at.e - centre.e) / r;
  const un = (at.n - centre.n) / r;
  return { radial: v.e * ue + v.n * un, tangential: v.e * un - v.n * ue };
}

/**
 * The 1-sigma error ellipse of a horizontal vector from its east and north sigmas and their correlation: semi-axes
 * and the azimuth of the major axis (degrees clockwise from north).
 */
export function errorEllipse(se: number, sn: number, corr = 0): { major: number; minor: number; azimuth: number } {
  const cee = se * se;
  const cnn = sn * sn;
  const cen = corr * se * sn;
  const mean = (cee + cnn) / 2;
  const diff = Math.sqrt(((cee - cnn) / 2) ** 2 + cen * cen);
  const l1 = mean + diff;
  const l2 = Math.max(0, mean - diff);
  // Angle of the major axis from east, counter-clockwise; converted to an azimuth from north.
  const theta = 0.5 * Math.atan2(2 * cen, cee - cnn);
  const az = (90 - (theta * 180) / Math.PI + 360) % 180;
  return { major: Math.sqrt(l1), minor: Math.sqrt(l2), azimuth: az };
}
