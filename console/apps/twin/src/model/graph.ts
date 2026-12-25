/**
 * The dependency graph of the network, built from the registry and the gateways' reports. An edge from A to B means
 * A needs B. Dependencies of one node in the same group are alternatives (two gateways carrying the same streams);
 * different groups are all needed (power and telemetry).
 */
import type { NetworkDocument } from "@openkaldera/registry";
import { resourceName } from "@openkaldera/sdk";
import type { DependencyRole, NodeKind, TwinEdge, TwinGraph, TwinNode } from "../api/schemas";

export type GatewayInfo = { id: string; name: string; stations: string[]; streams: string[] };
export type StationInfo = { station_id: string; channels: string[] };

export const PLATFORM_ID = "platform";
export const powerId = (siteId: string) => `power:${siteId}`;
export const gatewayId = (id: string) => `gw:${id}`;
export const hostId = (assetId: string) => `host:${assetId}`;

const PLACE_KIND: Record<string, NodeKind | undefined> = { post: "post", office: "office", repeater: "repeater" };

/** NET_STA_LOC_B_S_SS → STA, from an FDSN source id. */
export function stationOfSid(sid: string): string {
  const parts = sid.replace(/^FDSN:/, "").split("_");
  return parts[1] ?? "";
}

export function buildGraph(doc: NetworkDocument, gateways: GatewayInfo[], devices: StationInfo[] = [], at = new Date().toISOString()): TwinGraph {
  const nodes: TwinNode[] = [];
  const edges: TwinEdge[] = [];
  const blank = { name: "", sub: "", site_id: "", station: "", lon: null, lat: null, link_kind: "", channels: [] as string[] };
  const add = (n: Partial<TwinNode> & Pick<TwinNode, "id" | "kind" | "label">) => nodes.push({ ...blank, ...n });
  const dep = (from: string, to: string, role: DependencyRole, group: string = role) => edges.push({ from, to, role, group });

  const rooms = new Map(doc.sites.filter((s) => s.kind === "room").map((s) => [s.id, s.parent_id]));
  const placeOf = (siteId: string) => rooms.get(siteId) || siteId;
  const sites = doc.sites.filter((s) => s.kind !== "room" && s.kind !== "depot" && !s.retired_at);
  const siteNode = new Map<string, string>();
  const volcano = doc.volcanoes[0]?.id ?? "";

  for (const s of sites) {
    const geo = s.placement.kind === "geo" && typeof s.placement.lon === "number" ? { lon: s.placement.lon, lat: s.placement.lat ?? null } : {};
    if (s.kind === "station") {
      const code = s.code || s.id;
      siteNode.set(s.id, code);
      add({ id: code, kind: "station", label: code, sub: s.display_name, site_id: s.id, station: code, name: s.station_name || resourceName("station", volcano, code) || s.name, ...geo });
    } else {
      const kind = PLACE_KIND[s.kind];
      if (!kind) continue;
      siteNode.set(s.id, s.id);
      add({ id: s.id, kind, label: s.display_name, sub: s.kind, site_id: s.id, name: s.name, ...geo });
    }
    add({ id: powerId(s.id), kind: "power", label: s.kind === "station" ? s.code || s.display_name : s.display_name, sub: s.kind === "station" ? "solar" : "mains", site_id: s.id, ...geo });
    dep(siteNode.get(s.id)!, powerId(s.id), "power");
  }

  const hub = sites.find((s) => s.kind === "office" && s.roles.includes("data-centre")) ?? sites.find((s) => s.kind === "office");
  add({ id: PLATFORM_ID, kind: "platform", label: "Platform", sub: "ingest · archive" });
  for (const g of gateways) {
    add({ id: gatewayId(g.id), kind: "gateway", label: g.id, sub: hub?.display_name ?? "", name: g.name || resourceName("gateway", g.id) || "", site_id: hub?.id ?? "" });
    if (hub) dep(gatewayId(g.id), hub.id, "host");
    dep(gatewayId(g.id), PLATFORM_ID, "platform");
  }

  // Each link hangs off the end nearer the hub: the far end needs the link, the link needs the near end.
  const links = doc.links.filter((l) => siteNode.has(placeOf(l.from_site_id)) && siteNode.has(placeOf(l.to_site_id)));
  const hops = new Map<string, number>();
  if (hub) {
    hops.set(hub.id, 0);
    const queue = [hub.id];
    while (queue.length) {
      const here = queue.shift()!;
      for (const l of links) {
        const a = placeOf(l.from_site_id);
        const b = placeOf(l.to_site_id);
        const next = a === here ? b : b === here ? a : null;
        if (next && !hops.has(next)) {
          hops.set(next, hops.get(here)! + 1);
          queue.push(next);
        }
      }
    }
  }
  for (const l of links) {
    const a = placeOf(l.from_site_id);
    const b = placeOf(l.to_site_id);
    const [far, near] = (hops.get(a) ?? 99) >= (hops.get(b) ?? 99) ? [a, b] : [b, a];
    const label = l.id.replace(/^link-/, "");
    add({ id: l.id, kind: "link", label, sub: l.kind, link_kind: l.kind, name: l.name || resourceName("link", l.id) || "" });
    dep(siteNode.get(far)!, l.id, sites.find((s) => s.id === far)?.kind === "station" ? "telemetry" : "uplink");
    dep(l.id, siteNode.get(near)!, "relay");
  }

  const carried = new Map<string, string[]>();
  for (const g of gateways) for (const st of g.stations) carried.set(st, [...(carried.get(st) ?? []), g.id]);
  const instrumentSite = new Map(doc.instruments.map((i) => [i.id, i.site_id]));
  const hostsOf = new Map<string, Set<string>>();
  for (const a of doc.acquisitions) {
    if (!a.host_asset_id || a.state === "retired") continue;
    for (const ins of a.instrument_ids) {
      const node = siteNode.get(instrumentSite.get(ins) ?? "");
      if (!node) continue;
      hostsOf.set(node, (hostsOf.get(node) ?? new Set()).add(a.host_asset_id));
    }
  }
  const hostsAdded = new Set<string>();
  for (const [node, hosts] of hostsOf) {
    for (const h of hosts) {
      if (!hostsAdded.has(h)) {
        hostsAdded.add(h);
        const asset = doc.assets.find((x) => x.id === h);
        const where = asset?.site_id ? placeOf(asset.site_id) : "";
        add({ id: hostId(h), kind: "host", label: asset?.asset_tag || h, sub: asset?.model ?? "", site_id: where, name: asset?.name || resourceName("asset", h) || "" });
        if (where && siteNode.has(where)) dep(hostId(h), powerId(where), "power");
      }
      dep(node, hostId(h), "acquisition");
    }
  }

  const devChannels = new Map(devices.map((d) => [d.station_id, d.channels]));
  for (const n of nodes) {
    if (n.kind !== "station") continue;
    for (const g of carried.get(n.station) ?? []) dep(n.id, gatewayId(g), "gateway");
    const streams = gateways.flatMap((g) => g.streams.filter((sid) => stationOfSid(sid) === n.station && !/_L_O_G$/.test(sid)));
    n.channels = [...new Set([...streams, ...(devChannels.get(n.station) ?? [])])].sort();
  }
  return { generated_at: at, nodes, edges };
}

/** Each node's dependencies, grouped: every group is needed, any member of a group is enough. */
export function dependencyGroups(g: TwinGraph): Map<string, Map<string, string[]>> {
  const out = new Map<string, Map<string, string[]>>();
  for (const e of g.edges) {
    const groups = out.get(e.from) ?? new Map<string, string[]>();
    groups.set(e.group, [...(groups.get(e.group) ?? []), e.to]);
    out.set(e.from, groups);
  }
  return out;
}

/** Who needs each node, directly. */
export function dependents(g: TwinGraph): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of g.edges) out.set(e.to, [...(out.get(e.to) ?? []), e.from]);
  return out;
}

/** Everything a node needs, transitively, nearest first. */
export function upstreamOf(g: TwinGraph, id: string): string[] {
  const groups = dependencyGroups(g);
  const seen = new Set<string>([id]);
  const order: string[] = [];
  const queue = [id];
  while (queue.length) {
    const here = queue.shift()!;
    for (const deps of groups.get(here)?.values() ?? []) {
      for (const d of deps) {
        if (seen.has(d)) continue;
        seen.add(d);
        order.push(d);
        queue.push(d);
      }
    }
  }
  return order;
}
