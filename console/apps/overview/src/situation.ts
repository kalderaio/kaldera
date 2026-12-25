/** The situation board's answers: are we blind anywhere, where and why, and since when. */
import type { HealthReport, StationState, TrackedIncident } from "@openkaldera/sdk";
import type { NetworkDocument } from "@openkaldera/registry";
import { worst, type Freshness } from "@openkaldera/ui";

export { stationStates, streamAge, streamState, type StationState } from "@openkaldera/sdk";

/** The platform layers, bottom to top, and the app that owns each. */
export const LAYER_ORDER = ["field-infrastructure", "connectivity", "acquisition", "streams", "data-services", "applications"] as const;
export type LayerId = (typeof LAYER_ORDER)[number];
export const LAYER_APP: Record<LayerId, string> = {
  "field-infrastructure": "/network",
  connectivity: "/network",
  acquisition: "/gateways",
  streams: "/stream-health",
  "data-services": "/services",
  applications: "/apps",
};

export type LayerState = { layer: LayerId; open: number; status: Freshness };

/** A layer with an open incident rooted in it is stopped; layers above it are only impacted, so they stay ok. */
export function layerStates(report: HealthReport): LayerState[] {
  const counts = new Map<string, number>();
  for (const i of report.open) counts.set(i.root.layer, (counts.get(i.root.layer) ?? 0) + 1);
  for (const [layer, n] of Object.entries(report.incidents_by_layer)) counts.set(layer, Math.max(counts.get(layer) ?? 0, n));
  return LAYER_ORDER.map((layer) => {
    const open = counts.get(layer) ?? 0;
    return { layer, open, status: open > 0 ? "stopped" : "ok" };
  });
}

/** The lowest layer with an open incident: the place to start (a fault low in the stack explains those above). */
export function lowestFault(report: HealthReport): LayerId | null {
  return layerStates(report).find((l) => l.open > 0)?.layer ?? null;
}

export type SiteState = { id: string; status: Freshness; age: number | null };

/**
 * Every place on the map takes the worst state of what it hosts:
 *  - a station: its streams (unknown when the platform has no stream for it; planned stations are left out);
 *  - a post: the stations whose route to the office runs through it;
 *  - an office: open incidents in the acquisition and data-services layers (its Scream! server, gateways and
 *    platform), else ok.
 */
export function siteStates(doc: NetworkDocument, stations: Map<string, StationState>, report: HealthReport): Map<string, SiteState> {
  const out = new Map<string, SiteState>();
  const byId = new Map(doc.sites.map((s) => [s.id, s]));
  for (const s of doc.sites) {
    if (s.kind !== "station" || s.planned_only) continue;
    const st = stations.get(`${s.network_code}.${s.code}`);
    out.set(s.id, { id: s.id, status: st?.status ?? "unknown", age: st?.age ?? null });
  }
  // Posts: follow each station's links up to the office, collecting the posts on the way.
  const up = new Map<string, string[]>();
  for (const l of doc.links) up.set(l.from_site_id, [...(up.get(l.from_site_id) ?? []), l.to_site_id]);
  const behind = new Map<string, Freshness[]>();
  for (const [id, st] of out) {
    const seen = new Set<string>();
    const queue = [...(up.get(id) ?? [])];
    while (queue.length) {
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (byId.get(next)?.kind === "post") behind.set(next, [...(behind.get(next) ?? []), st.status]);
      queue.push(...(up.get(next) ?? []));
    }
  }
  for (const s of doc.sites) {
    if (s.kind === "post") out.set(s.id, { id: s.id, status: behind.has(s.id) ? worst(behind.get(s.id)!) : "unknown", age: null });
  }
  const platformDown = report.open.some((i) => i.root.layer === "acquisition" || i.root.layer === "data-services");
  for (const s of doc.sites) if (s.kind === "office") out.set(s.id, { id: s.id, status: platformDown ? "stopped" : "ok", age: null });
  return out;
}

export type Verdict = { status: Freshness; stations: number; blind: number; late: number; open: number; lowest: LayerId | null };

/** Blind = no current data from a station (stopped or unknown); late counts separately. */
export function verdict(report: HealthReport, stations: Map<string, StationState>): Verdict {
  const list = [...stations.values()];
  const blind = list.filter((s) => s.status === "stopped" || s.status === "unknown").length;
  const late = list.filter((s) => s.status === "late").length;
  const open = report.open.length;
  const status: Freshness = list.length === 0 ? "unknown" : blind > 0 ? "stopped" : late > 0 || open > 0 ? "late" : "ok";
  return { status, stations: list.length, blind, late, open, lowest: lowestFault(report) };
}

export type IncidentSpan = { key: string; start: number; end: number | null; open: boolean; incident: TrackedIncident };

/** Open and resolved incidents that overlap the last `hours` hours, newest first. */
export function incidentSpans(open: TrackedIncident[], history: TrackedIncident[], now: number, hours = 24): IncidentSpan[] {
  const from = now - hours * 3600_000;
  const spans: IncidentSpan[] = [];
  for (const i of open) spans.push({ key: `${i.key}@${i.opened_at}`, start: Date.parse(i.opened_at), end: null, open: true, incident: i });
  for (const i of history) {
    const end = i.resolved_at ? Date.parse(i.resolved_at) : null;
    if (end !== null && end < from) continue;
    spans.push({ key: `${i.key}@${i.opened_at}`, start: Date.parse(i.opened_at), end, open: false, incident: i });
  }
  return spans.filter((s) => Number.isFinite(s.start)).sort((a, b) => b.start - a.start);
}
