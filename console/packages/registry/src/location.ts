/**
 * Where an object is, for the location panel on every detail page: a site, a volcano or an asset.
 *
 * - Geographic places have WGS 84 coordinates; the panel shows them on a map with the volcano, the nearest post
 *   and the site's hub (the site its link goes to) faint behind it.
 * - Rooms, and assets in rooms, have metres within a building; the panel shows the floor plan, with an inset of
 *   the building on the map.
 * - A redacted placement (a caller without geo:restricted) is "location restricted": never a guessed point.
 */
import type { NetworkDocument, Site } from "./schema";

export type LonLat = { lon: number; lat: number };
export type Volcano = NetworkDocument["volcanoes"][number];
export type Asset = NetworkDocument["assets"][number];

export type Located =
  | { kind: "geo"; at: LonLat; elevation: number | null; site: Site | null; volcano: Volcano | null }
  | { kind: "room"; room: Site; building: Site | null; x: number | null; y: number | null }
  | { kind: "storage"; store: string }
  | { kind: "restricted" }
  | { kind: "none" };

export type Target = { type: "site" | "volcano" | "asset"; id: string };

const geo = (p: { kind: string; lon?: number; lat?: number; elevation_m?: number }): p is { kind: "geo"; lon: number; lat: number; elevation_m?: number } =>
  p.kind === "geo" && typeof p.lon === "number" && typeof p.lat === "number";

function siteLocated(doc: NetworkDocument, s: Site, at?: { x?: number; y?: number }): Located {
  if (s.placement.kind === "redacted") return { kind: "restricted" };
  if (s.kind === "room") {
    const building = doc.sites.find((b) => b.id === s.parent_id) ?? null;
    return { kind: "room", room: s, building, x: at?.x ?? null, y: at?.y ?? null };
  }
  if (geo(s.placement)) return { kind: "geo", at: { lon: s.placement.lon, lat: s.placement.lat }, elevation: s.placement.elevation_m ?? null, site: s, volcano: null };
  return { kind: "none" };
}

export function locate(doc: NetworkDocument, t: Target): Located {
  if (t.type === "volcano") {
    const v = doc.volcanoes.find((x) => x.id === t.id);
    if (!v) return { kind: "none" };
    if (v.placement.kind === "redacted") return { kind: "restricted" };
    return geo(v.placement) ? { kind: "geo", at: { lon: v.placement.lon, lat: v.placement.lat }, elevation: v.placement.elevation_m ?? null, site: null, volcano: v } : { kind: "none" };
  }
  if (t.type === "site") {
    const s = doc.sites.find((x) => x.id === t.id);
    return s ? siteLocated(doc, s) : { kind: "none" };
  }
  const a = doc.assets.find((x) => x.id === t.id);
  if (!a) return { kind: "none" };
  if (a.placement.kind === "redacted") return { kind: "restricted" };
  if (a.placement.kind === "storage") return { kind: "storage", store: a.placement.store ?? "" };
  const s = a.site_id ? doc.sites.find((x) => x.id === a.site_id) : undefined;
  if (!s) return { kind: "none" };
  return siteLocated(doc, s, { x: a.placement.x, y: a.placement.y });
}

// ---- distance and bearing --------------------------------------------------------------------------

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distance(a: LonLat, b: LonLat): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Initial bearing from a to b, degrees clockwise from north (0–360). */
export function bearing(a: LonLat, b: LonLat): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Compass = (typeof COMPASS)[number];

export function compass(deg: number): Compass {
  return COMPASS[Math.round(deg / 45) % 8]!;
}

/** The volcano a site monitors (its first), or the nearest placed volcano. */
export function summitFor(doc: NetworkDocument, at: LonLat, site: Site | null): Volcano | null {
  const placed = doc.volcanoes.filter((v) => geo(v.placement));
  const own = site?.monitors?.map((id) => placed.find((v) => v.id === id)).find(Boolean);
  if (own) return own;
  return placed.sort((a, b) => distance(at, a.placement as LonLat) - distance(at, b.placement as LonLat))[0] ?? null;
}

/** "6.2 km SW of the summit": distance and direction of a point as seen from the summit. */
export function fromSummit(summit: LonLat, at: LonLat): { km: number; direction: Compass } | null {
  const m = distance(summit, at);
  if (m < 50) return null;
  return { km: m / 1000, direction: compass(bearing(summit, at)) };
}

// ---- neighbours shown faintly on the map ------------------------------------------------------------

export type Neighbours = { volcano: Volcano | null; post: Site | null; hub: Site | null };

/** The volcano, the nearest other post, and the site's hub (the site its first link goes to). */
export function neighbours(doc: NetworkDocument, at: LonLat, self: Site | null, volcano: Volcano | null): Neighbours {
  const link = self ? doc.links.find((l) => l.from_site_id === self.id) : undefined;
  const hubSite = link ? doc.sites.find((s) => s.id === link.to_site_id) : undefined;
  const hub = hubSite && geo(hubSite.placement) ? hubSite : null;
  // The nearest post other than the site itself and its hub (the hub is already drawn).
  const posts = doc.sites.filter((s) => s.kind === "post" && s.id !== self?.id && s.id !== hub?.id && geo(s.placement));
  const post = posts.sort((a, b) => distance(at, a.placement as LonLat) - distance(at, b.placement as LonLat))[0] ?? null;
  return { volcano: volcano && geo(volcano.placement) ? volcano : null, post, hub };
}
