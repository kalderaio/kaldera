import { BACKLOG_ATTENTION_BYTES, formatBytes, type StationRow } from "@openkaldera/sdk";
import type { FeedItem, Texts } from "../types";

/** Offline stations (warning) and stations with a large upload backlog (information). */
export function fromStations(stations: StationRow[], tx: Texts): FeedItem[] {
  const out: FeedItem[] = [];
  for (const s of stations) {
    const href = `/stations/${encodeURIComponent(s.station_id)}`;
    if (s.status === "offline") {
      out.push({ id: `station:${s.station_id}:offline`, source: "station", severity: "warning", title: s.station_id, detail: tx.stationOffline, at: Date.parse(s.last_seen), href });
    } else if (s.pending_bytes > BACKLOG_ATTENTION_BYTES) {
      out.push({ id: `station:${s.station_id}:backlog`, source: "station", severity: "info", title: s.station_id, detail: tx.stationBacklog(formatBytes(s.pending_bytes)), at: Date.parse(s.last_seen), href });
    }
  }
  return out;
}
