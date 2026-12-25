/** Open incidents grouped by layer and reason (eighteen dead channels are one problem seen eighteen times). */
import { parseSid, type TrackedIncident } from "@openkaldera/sdk";
import { LAYERS } from "../model";

export type StationCount = { station: string; count: number };

export type IncidentGroup = {
  key: string;
  layer: string;
  reason: string;
  incidents: TrackedIncident[];
  stations: StationCount[];
  /** The earliest opened_at in the group. */
  oldest: string;
};

/** The station an incident's root belongs to: "ST01" for a channel or stream SID, else the resource id itself. */
export function stationOf(inc: TrackedIncident): string {
  const p = parseSid(inc.root.id);
  return p ? p.station : inc.root.id;
}

/**
 * Groups by layer and reason, lowest layer first, then the largest group; incidents within a group by station and
 * id. With `layer`, only that layer's incidents.
 */
export function groupIncidents(open: TrackedIncident[], layer: string | null = null): IncidentGroup[] {
  const groups = new Map<string, IncidentGroup>();
  for (const inc of open) {
    if (layer && inc.root.layer !== layer) continue;
    const key = `${inc.root.layer}|${inc.reason}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, layer: inc.root.layer, reason: inc.reason, incidents: [], stations: [], oldest: inc.opened_at };
      groups.set(key, g);
    }
    g.incidents.push(inc);
    if (inc.opened_at < g.oldest) g.oldest = inc.opened_at;
  }
  const rank = (l: string) => {
    const i = (LAYERS as readonly string[]).indexOf(l);
    return i < 0 ? LAYERS.length : i;
  };
  return [...groups.values()]
    .map((g) => {
      const counts = new Map<string, number>();
      for (const inc of g.incidents) counts.set(stationOf(inc), (counts.get(stationOf(inc)) ?? 0) + 1);
      return {
        ...g,
        incidents: [...g.incidents].sort((a, b) => stationOf(a).localeCompare(stationOf(b)) || a.root.id.localeCompare(b.root.id)),
        stations: [...counts].map(([station, count]) => ({ station, count })).sort((a, b) => a.station.localeCompare(b.station)),
      };
    })
    .sort((a, b) => rank(a.layer) - rank(b.layer) || b.incidents.length - a.incidents.length || a.reason.localeCompare(b.reason));
}
