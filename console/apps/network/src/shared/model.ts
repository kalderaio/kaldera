import { formatNumber } from "@openkaldera/sdk";
import { dependents, hasGeo, isRetired, routeOf, roomsOf, type Link, type NetworkDocument, type Site } from "@openkaldera/registry";
import type { MapStatus } from "@openkaldera/ui";
import type { LinkProbe } from "../linkProbes";

export type StatusMap = Map<string, "online" | "offline" | "never_seen">;
export type ProbeMap = Map<string, LinkProbe>;

/** Map status of a place: telemetry status for stations, "facility" for staffed places. Rooms are not on the map. */
export function placeStatus(s: Site, stationStatus: StatusMap): MapStatus {
  if (s.planned_only) return "planned";
  if (s.kind !== "station") return "facility";
  return stationStatus.get(s.code) ?? "never_seen";
}

export function positionText(p: { kind: string; lon?: number; lat?: number }, restricted: string): string {
  if (p.kind === "redacted") return restricted;
  if (hasGeo(p)) return `${formatNumber(p.lat, { minimumFractionDigits: 4, maximumFractionDigits: 4 })}, ${formatNumber(p.lon, { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  return "—";
}

/** Places in use: not retired, not rooms. */
export const activePlaces = (doc: NetworkDocument) => doc.sites.filter((s) => s.kind !== "room" && !isRetired(s));

/**
 * What stops a place from being deleted, mirroring the registry (DeleteSite): anything recorded against it. An
 * empty list means it was registered by mistake and may be deleted; otherwise it is retired.
 */
export function historyOf(doc: NetworkDocument, id: string): ("rooms" | "instruments" | "equipment" | "links" | "log" | "files" | "surveys" | "readings")[] {
  const out: ReturnType<typeof historyOf> = [];
  if (doc.sites.some((s) => s.parent_id === id)) out.push("rooms");
  if (doc.instruments.some((i) => i.site_id === id)) out.push("instruments");
  if (doc.assets.some((a) => a.site_id === id)) out.push("equipment");
  if (doc.links.some((l) => l.from_site_id === id || l.to_site_id === id)) out.push("links");
  if (doc.events.some((e) => e.object_type === "site" && e.object_id === id && e.kind !== "created" && e.kind !== "updated")) out.push("log");
  if (doc.attachments.some((a) => a.object_type === "site" && a.object_id === id)) out.push("files");
  if (doc.datasets.some((d) => d.site_id === id)) out.push("surveys");
  if (doc.manual_observations.some((m) => m.site_id === id || m.observed_from_site_id === id)) out.push("readings");
  return out;
}

/** Equipment installed or in repair at a place or its rooms: retiring is refused until it is moved. */
export function busyEquipment(doc: NetworkDocument, id: string) {
  const within = new Set([id, ...roomsOf(doc, id).map((r) => r.id)]);
  return doc.assets.filter((a) => a.site_id && within.has(a.site_id) && (a.lifecycle === "installed" || a.lifecycle === "in_repair"));
}

/** Worst state of a place's links, for the station list: down beats no current probe beats up. */
export function linksState(doc: NetworkDocument, id: string, probes: ProbeMap): "ok" | "stopped" | "unknown" | "none" | "unprobed" {
  const mine = doc.links.filter((l) => l.from_site_id === id || l.to_site_id === id);
  if (mine.length === 0) return "none";
  const states = mine.map((l) => probes.get(l.id)?.status);
  if (states.includes("stopped")) return "stopped";
  if (states.every((s) => s === undefined)) return "unprobed";
  if (states.some((s) => s === "unknown")) return "unknown";
  return "ok";
}

export type StationFilter = { q: string; status: "" | "online" | "offline" | "never_seen" | "planned"; via: string; retired: boolean };

/** Stations, with the first place their data passes through ("via"), filtered. Retired stations only on request. */
export function stationRows(doc: NetworkDocument, stationStatus: StatusMap, f: StationFilter) {
  const q = f.q.trim().toLowerCase();
  return doc.sites
    .filter((s) => s.kind === "station")
    .map((s) => ({ site: s, status: placeStatus(s, stationStatus), via: routeOf(doc, s.id)[1] ?? null, retired: isRetired(s) }))
    .filter((r) => (f.retired ? true : !r.retired))
    .filter((r) => !f.status || r.status === f.status)
    .filter((r) => !f.via || r.via?.id === f.via)
    .filter((r) => !q || [r.site.code, r.site.display_name, r.via?.display_name ?? ""].some((v) => v.toLowerCase().includes(q)))
    .sort((a, b) => Number(a.retired) - Number(b.retired) || a.site.code.localeCompare(b.site.code));
}

export const PLACE_KINDS = ["post", "office", "repeater", "depot"] as const;
export type PlaceFilter = { q: string; kind: "" | (typeof PLACE_KINDS)[number]; role: string; retired: boolean };

/** Posts, offices, repeaters and depots, with the stations they relay and their rooms, filtered. */
export function placeRows(doc: NetworkDocument, f: PlaceFilter) {
  const q = f.q.trim().toLowerCase();
  return doc.sites
    .filter((s) => (PLACE_KINDS as readonly string[]).includes(s.kind))
    .map((s) => ({
      site: s,
      relays: dependents(doc, s.id).filter((d) => d.kind === "station"),
      rooms: roomsOf(doc, s.id).filter((r) => !isRetired(r)),
      route: routeOf(doc, s.id).slice(1),
      retired: isRetired(s),
    }))
    .filter((r) => (f.retired ? true : !r.retired))
    .filter((r) => !f.kind || r.site.kind === f.kind)
    .filter((r) => !f.role || r.site.roles.includes(f.role as never))
    .filter((r) => !q || [r.site.display_name, ...r.relays.map((d) => d.code)].some((v) => v.toLowerCase().includes(q)))
    .sort((a, b) => Number(a.retired) - Number(b.retired) || PLACE_KINDS.indexOf(a.site.kind as never) - PLACE_KINDS.indexOf(b.site.kind as never) || a.site.display_name.localeCompare(b.site.display_name));
}

export type LinkState = "ok" | "stopped" | "unknown" | "unprobed";
export type LinkFilter = { q: string; kind: string; state: "" | LinkState };

/** The stations whose route to the office uses a link. */
export function carriedBy(doc: NetworkDocument, l: Link): Site[] {
  return doc.sites.filter((s) => {
    if (s.kind !== "station" || isRetired(s)) return false;
    const r = routeOf(doc, s.id);
    return r.some((x, i) => i > 0 && r[i - 1]!.id === l.from_site_id && x.id === l.to_site_id);
  });
}

/** Links with their ends, probe state and the stations that depend on them, filtered; down links first. */
export function linkRows(doc: NetworkDocument, probes: ProbeMap, f: LinkFilter) {
  const byId = new Map(doc.sites.map((s) => [s.id, s]));
  const q = f.q.trim().toLowerCase();
  const rank: Record<LinkState, number> = { stopped: 0, unknown: 1, ok: 2, unprobed: 3 };
  return doc.links
    .map((l) => {
      const p = probes.get(l.id);
      const state: LinkState = !p ? "unprobed" : p.status === "ok" ? "ok" : p.status === "stopped" ? "stopped" : "unknown";
      return { link: l, from: byId.get(l.from_site_id), to: byId.get(l.to_site_id), probe: p, state, carries: carriedBy(doc, l) };
    })
    .filter((r) => !f.kind || r.link.kind === f.kind)
    .filter((r) => !f.state || r.state === f.state)
    .filter((r) => !q || [r.from?.display_name, r.from?.code, r.to?.display_name, r.to?.code, r.link.id].some((v) => (v ?? "").toLowerCase().includes(q)))
    .sort((a, b) => rank[a.state] - rank[b.state] || (a.from?.display_name ?? "").localeCompare(b.from?.display_name ?? ""));
}
