/**
 * Whether data moves over each link. A probe only says that the far end answers, so a link counts as flowing
 * only while data from a station behind it arrives.
 */
import { parseSid, type GatewayReport, type StationStatus } from "@openkaldera/sdk";
import { ageSeconds, classify, type LinkFlow } from "@openkaldera/ui";
import type { LinkProbe } from "./linkProbes";
import type { NetworkDocument } from "./schema";
import { isRetired, routeOf } from "./sites";

/** Loss from which a link is shown as weak: the platform's default warning limit. */
export const WEAK_LOSS = 0.05;

export type LinkFlowState = {
  /** null: nothing current says whether data moves. */
  flow: LinkFlow | null;
  reason: "linkDown" | "noData" | "loss" | "probeOnly" | null;
  /** Codes of the stations behind the link whose data arrives, and of those whose data does not. */
  arriving: string[];
  missing: string[];
};

/**
 * Whether each station's data arrives, by station code: its own status reports or a stream at a gateway. A station
 * nothing current is known about is absent, so stale information never reads as good.
 */
export function stationArrivals(stations: { station_id: string; status: StationStatus }[], reports: GatewayReport[], now: number): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const note = (code: string, arrives: boolean) => out.set(code, arrives || (out.get(code) ?? false));
  for (const s of stations) if (s.status !== "never_seen") note(s.station_id, s.status === "online");
  for (const r of reports) {
    if (!r.online || classify("gatewayReport", ageSeconds(r.received_at, now)) === "stopped") continue;
    for (const s of r.status.streams) {
      const code = parseSid(s.sid)?.station;
      const state = classify("gatewayStream", ageSeconds(s.last_arrival, now));
      if (code && state !== "unknown") note(code, state !== "stopped");
    }
  }
  return out;
}

export function linkFlows(doc: NetworkDocument, probes: Map<string, LinkProbe>, arrivals: Map<string, boolean>): Map<string, LinkFlowState> {
  const behind = new Map<string, { arriving: string[]; missing: string[] }>();
  const hop = (from: string, to: string) => `${from}\n${to}`;
  for (const s of doc.sites) {
    const arrives = s.kind === "station" && !s.planned_only && !isRetired(s) ? arrivals.get(s.code) : undefined;
    if (arrives === undefined) continue;
    routeOf(doc, s.id).forEach((to, i, route) => {
      if (i === 0) return;
      const key = hop(route[i - 1]!.id, to.id);
      const b = behind.get(key) ?? { arriving: [], missing: [] };
      b[arrives ? "arriving" : "missing"].push(s.code);
      behind.set(key, b);
    });
  }
  const planned = new Set(doc.sites.filter((s) => s.planned_only).map((s) => s.id));
  return new Map(
    doc.links.map((l) => {
      const { arriving, missing } = behind.get(hop(l.from_site_id, l.to_site_id)) ?? { arriving: [], missing: [] };
      const p = probes.get(l.id);
      const as = (flow: LinkFlowState["flow"], reason: LinkFlowState["reason"] = null): [string, LinkFlowState] => [l.id, { flow, reason, arriving, missing }];
      if (planned.has(l.from_site_id) || planned.has(l.to_site_id)) return as(null);
      if (p?.status === "stopped") return arriving.length > 0 && missing.length === 0 ? as("weak", "probeOnly") : as("down", "linkDown");
      if (arriving.length > 0) return p?.status === "ok" && (p.loss ?? 0) >= WEAK_LOSS ? as("weak", "loss") : as("flowing");
      return missing.length > 0 ? as("silent", "noData") : as(null);
    }),
  );
}

/**
 * Links to act on, most urgent first. A silent link is left out when a listed one already explains all its
 * silent stations.
 */
export function flowProblems(flows: Map<string, LinkFlowState>): { id: string; state: LinkFlowState }[] {
  const rank = { down: 0, silent: 1, weak: 2, flowing: 3 } as const;
  const explained = new Set<string>();
  return [...flows]
    .flatMap(([id, state]) => (state.flow && state.flow !== "flowing" ? [{ id, state, rank: rank[state.flow] }] : []))
    .sort((a, b) => a.rank - b.rank || b.state.missing.length - a.state.missing.length)
    .filter(({ state }) => {
      if (state.flow === "silent" && state.missing.every((c) => explained.has(c))) return false;
      state.missing.forEach((c) => explained.add(c));
      return true;
    })
    .map(({ id, state }) => ({ id, state }));
}
