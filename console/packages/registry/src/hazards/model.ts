import { z } from "zod";
import type { LonLat } from "@openkaldera/ui";

export type Position = [number, number];
/** GeoJSON MultiPolygon coordinates. */
export type Areas = Position[][][];

const nullableText = z.string().nullish().transform((v) => v ?? "");
export const hazardMapSchema = z.object({
  title: z.string(),
  source: z.string(),
  issued: z.string(),
  zones: z.array(z.object({ name: z.string(), meaning: nullableText, color: z.string(), areas: z.array(z.array(z.array(z.tuple([z.number(), z.number()])))) })),
});
/** A volcano's hazard zones, the most dangerous first: a planning map of where flows could reach. */
export type HazardMap = z.infer<typeof hazardMapSchema>;
export type HazardZone = HazardMap["zones"][number];

/** Drawing and saving stay quick up to this many points; larger files are simplified. */
export const MAX_POINTS = 10_000;
const ZONE_COLORS = ["#c62828", "#ef6c00", "#f9a825", "#2e7d32", "#1565c0", "#6a1b9a"];
const MAX_ZONES = 12;

export type ZoneFile = { features: { props: Record<string, string>; areas: Areas }[]; fields: string[]; field: string };
export type ZoneFileError = "notJson" | "notGeoJson" | "notWgs84" | "noAreas" | "tooMany";

type Geometry = { type?: string; coordinates?: unknown; geometries?: Geometry[] };

function readRing(raw: unknown): Position[] | "notWgs84" | null {
  if (!Array.isArray(raw)) return null;
  const out: Position[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) return "notWgs84";
    const q: Position = [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
    const last = out.at(-1);
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  const [a, b] = [out[0], out.at(-1)];
  if (a && b && (a[0] !== b[0] || a[1] !== b[1])) out.push([...a]);
  return out.length >= 4 ? out : null;
}

/** Reads the polygons of a GeoJSON file, and the attributes that could name their zones. */
export function readZoneFile(text: string): ZoneFile | ZoneFileError {
  let g: { type?: string; crs?: { properties?: { name?: unknown } }; features?: unknown[]; properties?: unknown; geometry?: Geometry } & Geometry;
  try {
    g = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return "notJson";
  }
  if (!g || typeof g !== "object" || typeof g.type !== "string") return "notGeoJson";
  const crs = g.crs?.properties?.name;
  if (typeof crs === "string" && !/CRS84|4326/.test(crs)) return "notWgs84";
  const raw = (g.type === "FeatureCollection" ? (g.features ?? []) : g.type === "Feature" ? [g] : [{ geometry: g, properties: {} }]) as { geometry?: Geometry | null; properties?: Record<string, unknown> | null }[];
  const features: ZoneFile["features"] = [];
  let projected = false;
  for (const f of raw) {
    const areas: Areas = [];
    const walk = (geo: Geometry | null | undefined) => {
      if (geo?.type === "GeometryCollection") geo.geometries?.forEach(walk);
      const polygons = geo?.type === "Polygon" ? [geo.coordinates] : geo?.type === "MultiPolygon" ? geo.coordinates : [];
      for (const polygon of Array.isArray(polygons) ? polygons : []) {
        const rings = (Array.isArray(polygon) ? polygon : []).map(readRing);
        if (rings.includes("notWgs84")) projected = true;
        else if (rings[0]) areas.push(rings.filter((r): r is Position[] => r !== null));
      }
    };
    walk(f?.geometry);
    const props = Object.fromEntries(Object.entries(f?.properties ?? {}).flatMap(([k, v]) => (typeof v === "string" || typeof v === "number" ? [[k, String(v).trim()]] : [])));
    if (areas.length) features.push({ props, areas });
  }
  if (projected) return "notWgs84";
  if (features.length === 0) return "noAreas";
  const fields = [...new Set(features.flatMap((f) => Object.keys(f.props)))].filter((k) => new Set(features.map((f) => f.props[k] ?? "")).size <= MAX_ZONES);
  const several = fields.filter((k) => new Set(features.map((f) => f.props[k] ?? "")).size > 1);
  const field = several.find((k) => /zon|krb|hazard|bahaya|class|kelas|level/i.test(k)) ?? several[0] ?? fields[0] ?? "";
  if (!field && features.length > 1 && features.some((f) => Object.keys(f.props).length > 0)) return "tooMany";
  return { features, fields, field };
}

/** Zones from a file, one per value of `field`. The order is a guess, III before II before I, that a person checks. */
export function zonesFrom(file: ZoneFile, field: string, unnamed: string): HazardZone[] {
  const by = new Map<string, Areas>();
  for (const f of file.features) {
    const name = (field && f.props[field]) || unnamed;
    by.set(name, [...(by.get(name) ?? []), ...f.areas]);
  }
  return [...by]
    .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
    .map(([name, areas], i) => ({ name: name.slice(0, 60), meaning: "", color: ZONE_COLORS[i % ZONE_COLORS.length]!, areas }));
}

export const pointCount = (zones: HazardZone[]) => zones.reduce((n, z) => n + z.areas.reduce((m, p) => m + p.reduce((k, r) => k + r.length, 0), 0), 0);

const M_PER_DEG = 111_320;

function simplifyRing(ring: Position[], metres: number): Position[] {
  const kx = Math.cos((ring[0]![1] * Math.PI) / 180) * M_PER_DEG;
  const off = (p: Position, a: Position, b: Position) => {
    const [px, py, bx, by] = [(p[0] - a[0]) * kx, (p[1] - a[1]) * M_PER_DEG, (b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG];
    const len = bx * bx + by * by;
    const f = len ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
    return Math.hypot(px - f * bx, py - f * by);
  };
  const keep = new Set([0, ring.length - 1]);
  const stack: [number, number][] = [[0, ring.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let far = 0;
    let at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = off(ring[k]!, ring[i]!, ring[j]!);
      if (d > far) [far, at] = [d, k];
    }
    if (at > 0 && far > metres) {
      keep.add(at);
      stack.push([i, at], [at, j]);
    }
  }
  return keep.size >= 4 ? ring.filter((_, i) => keep.has(i)) : ring;
}

/** Zones with at most MAX_POINTS points where possible, and how far an outline may have moved (0: unchanged). */
export function simplify(zones: HazardZone[]): { zones: HazardZone[]; metres: number } {
  let out = zones;
  let metres = 0;
  while (pointCount(out) > MAX_POINTS && metres < 80) {
    metres = metres ? metres * 2 : 5;
    out = zones.map((z) => ({ ...z, areas: z.areas.map((p) => p.map((r) => simplifyRing(r, metres))) }));
  }
  return { zones: out, metres };
}

function insideRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const insideZone = (p: Position, z: HazardZone) => z.areas.some(([outer, ...holes]) => !!outer && insideRing(p, outer) && !holes.some((h) => insideRing(p, h)));

function crosses(a: Position, b: Position, c: Position, d: Position): boolean {
  const side = (p: Position, q: Position, r: Position) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) > 0 !== side(a, b, d) > 0 && side(c, d, a) > 0 !== side(c, d, b) > 0;
}

/** The most dangerous zone a position is in. */
export function zoneAt(map: HazardMap, p: LonLat): HazardZone | null {
  return map.zones.find((z) => insideZone([p.lon, p.lat], z)) ?? null;
}

/** The most dangerous zone a straight path passes through. */
export function zoneOnPath(map: HazardMap, from: LonLat, to: LonLat): HazardZone | null {
  const a: Position = [from.lon, from.lat];
  const b: Position = [to.lon, to.lat];
  return map.zones.find((z) => insideZone(a, z) || insideZone(b, z) || z.areas.some((p) => p.some((r) => r.some((q, i) => i > 0 && crosses(a, b, r[i - 1]!, q))))) ?? null;
}

/** The corners of the box around the zones, for fitting a map to them. */
export function zoneCorners(map: HazardMap): LonLat[] {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const z of map.zones) for (const p of z.areas) for (const r of p) for (const [x, y] of r) [w, s, e, n] = [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)];
  return Number.isFinite(w) ? [{ lon: w, lat: s }, { lon: e, lat: n }] : [];
}
