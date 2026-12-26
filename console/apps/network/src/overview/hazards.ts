import { hasGeo, zoneAt, zoneOnPath, type HazardMap, type NetworkDocument } from "@openkaldera/registry";
import { activePlaces } from "../shared/model";

export type ZoneContents = { zone: string; color: string; sites: string[]; links: string[] };

/** What each zone holds: every place and link under the most dangerous zone it is in. Hidden positions are left out. */
export function zoneContents(doc: NetworkDocument, map: HazardMap): ZoneContents[] {
  const out = new Map(map.zones.map((z) => [z, { zone: z.name, color: z.color, sites: [] as string[], links: [] as string[] }]));
  const at = new Map(activePlaces(doc).flatMap((s) => (hasGeo(s.placement) ? [[s.id, s.placement] as const] : [])));
  for (const [id, p] of at) {
    const z = zoneAt(map, p);
    if (z) out.get(z)!.sites.push(id);
  }
  for (const l of doc.links) {
    const [a, b] = [at.get(l.from_site_id), at.get(l.to_site_id)];
    const z = a && b ? zoneOnPath(map, a, b) : null;
    if (z) out.get(z)!.links.push(l.id);
  }
  return [...out.values()];
}

export function zoneOfSite(doc: NetworkDocument, id: string, maps: HazardMap[]): string | null {
  const p = doc.sites.find((s) => s.id === id)?.placement;
  if (!p || !hasGeo(p)) return null;
  return maps.map((m) => zoneAt(m, p)?.name).find((n) => n !== undefined) ?? null;
}
