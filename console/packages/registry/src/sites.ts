/** Helpers over sites. */
import { format } from "@openkaldera/i18n";
import { registryMessages } from "./messages";
import type { NetworkDocument, Site, SiteKind, SiteRole } from "./schema";

/** A site kind's label in the current locale. */
export const KIND_LABEL: Record<SiteKind, string> = new Proxy({} as Record<SiteKind, string>, {
  get: (_t, k: string) => format(registryMessages, `kind.${k}` as never),
});

/** A role's label in the current locale. */
export const ROLE_LABEL: Record<SiteRole, string> = new Proxy({} as Record<SiteRole, string>, {
  get: (_t, k: string) => format(registryMessages, `role.${k}` as never),
});

/** A lifecycle state's label in the current locale. */
export const lifecycleLabel = (state: string): string =>
  `lifecycle.${state}` in registryMessages.en ? format(registryMessages, `lifecycle.${state}` as never) : state;

/** Short label: the station code for stations, the name for everything else. */
export function siteLabel(s: Site): string {
  return s.kind === "station" && s.code ? s.code : s.display_name;
}

export const isStation = (s: Site) => s.kind === "station";

/** The network page of a place on a map: a volcano's or a site's. */
export function placePath(doc: NetworkDocument, id: string): string {
  const kind = doc.volcanoes.some((v) => v.id === id) ? "volcanoes" : "sites";
  return `/network/${kind}/${encodeURIComponent(id)}`;
}

/** Rooms inside a site, sorted by name. */
export function roomsOf(doc: NetworkDocument, parentId: string): Site[] {
  return doc.sites.filter((s) => s.kind === "room" && s.parent_id === parentId).sort((a, b) => a.display_name.localeCompare(b.display_name));
}

/** "Server room · Kantor Utama" for rooms, the site label otherwise. */
export function siteLocation(doc: NetworkDocument, id: string): string {
  const s = doc.sites.find((x) => x.id === id);
  if (!s) return id;
  if (s.kind === "room") {
    const parent = doc.sites.find((x) => x.id === s.parent_id);
    return parent ? `${s.display_name} · ${parent.display_name}` : s.display_name;
  }
  return siteLabel(s);
}

/**
 * The route from a site towards the operations centre: follow links from → to until a site with the
 * operations-centre role, a dead end or a loop. Returns the sites in order, starting with the given one.
 * A station's route tells an operator which post and link its data depends on.
 */
export function routeOf(doc: NetworkDocument, siteId: string): Site[] {
  const byId = new Map(doc.sites.map((s) => [s.id, s]));
  const out: Site[] = [];
  const seen = new Set<string>();
  let cur = byId.get(siteId);
  while (cur && !seen.has(cur.id)) {
    out.push(cur);
    seen.add(cur.id);
    if (cur.roles.includes("operations-centre")) break;
    const next = doc.links.find((l) => l.from_site_id === cur!.id);
    cur = next ? byId.get(next.to_site_id) : undefined;
  }
  return out;
}

/** Sites whose route passes through the given site (for a post: the stations relayed through it). */
export function dependents(doc: NetworkDocument, siteId: string): Site[] {
  return doc.sites.filter((s) => s.id !== siteId && s.kind !== "room" && routeOf(doc, s.id).some((r) => r.id === siteId));
}

/** Sites grouped by role, in the order of SITE_ROLES. Rooms are left out. */
export function byRole(doc: NetworkDocument): Map<SiteRole, Site[]> {
  const out = new Map<SiteRole, Site[]>();
  for (const s of doc.sites) {
    if (s.kind === "room") continue;
    for (const r of s.roles) {
      const list = out.get(r) ?? [];
      list.push(s);
      out.set(r, list);
    }
  }
  return out;
}

/** Whether a place is retired. */
export const isRetired = (s: Pick<Site, "retired_at">) => Boolean(s.retired_at);
