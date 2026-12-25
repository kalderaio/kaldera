export type LonLat = { lon: number; lat: number };
export type Coord = [number, number];

const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceM(a: LonLat, b: LonLat): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const toLonLat = (c: Coord): LonLat => ({ lon: c[0], lat: c[1] });

/** The point a distance along a line (clamped to its ends). */
export function along(line: Coord[], km: number): LonLat {
  if (line.length === 0) return { lon: 0, lat: 0 };
  let left = km * 1000;
  for (let i = 1; i < line.length; i++) {
    const a = toLonLat(line[i - 1]!);
    const b = toLonLat(line[i]!);
    const seg = distanceM(a, b);
    if (left <= seg && seg > 0) {
      const f = left / seg;
      return { lon: a.lon + (b.lon - a.lon) * f, lat: a.lat + (b.lat - a.lat) * f };
    }
    left -= seg;
  }
  return toLonLat(line[line.length - 1]!);
}

/** Chainage of the line's vertex nearest a point, in kilometres: where along the river a station sits. */
export function chainageKm(line: Coord[], p: LonLat): number {
  let best = Infinity;
  let at = 0;
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    if (i > 0) run += distanceM(toLonLat(line[i - 1]!), toLonLat(line[i]!));
    const d = distanceM(toLonLat(line[i]!), p);
    if (d < best) {
      best = d;
      at = run;
    }
  }
  return at / 1000;
}

/** Reads a GeoJSON Polygon or LineString (bare geometry, Feature or the first feature of a collection). */
export function parseGeometry(text: string, want: "Polygon" | "LineString"): Coord[] | null {
  let g: unknown;
  try {
    g = JSON.parse(text);
  } catch {
    return null;
  }
  const obj = g as { type?: string; geometry?: unknown; features?: { geometry?: unknown }[]; coordinates?: unknown };
  const geom = (obj.type === "FeatureCollection" ? obj.features?.[0]?.geometry : obj.type === "Feature" ? obj.geometry : obj) as { type?: string; coordinates?: unknown } | undefined;
  if (!geom || geom.type !== want) return null;
  const coords = (want === "Polygon" ? (geom.coordinates as unknown[] | undefined)?.[0] : geom.coordinates) as unknown;
  if (!Array.isArray(coords) || coords.length < (want === "Polygon" ? 4 : 2)) return null;
  const out: Coord[] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || typeof c[0] !== "number" || typeof c[1] !== "number" || Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) return null;
    out.push([c[0], c[1]]);
  }
  return out;
}

export const toGeoJSON = (coords: Coord[], kind: "Polygon" | "LineString") =>
  JSON.stringify(kind === "Polygon" ? { type: "Polygon", coordinates: [coords] } : { type: "LineString", coordinates: coords });
