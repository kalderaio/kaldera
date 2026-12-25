/** Is each station sending, from the health report. */
import { ageSeconds, classify, worst, type Freshness } from "@openkaldera/ui";
import { parseSid } from "./channels";
import type { HealthReport, StreamHealth } from "./waveforms";

/** A stream that stops before the archive is stopped; otherwise its archive age decides. No data is unknown. */
export function streamState(s: StreamHealth, now: number): Freshness {
  if (s.stops_at) return "stopped";
  const newest = s.archive_last_end ?? s.ingest_last_end ?? s.gateway_last_end ?? null;
  return classify("stream", ageSeconds(newest, now));
}

/** Age (s) of the newest sample a stream has in the archive, or the furthest hop it reached. */
export function streamAge(s: StreamHealth, now: number): number | null {
  return ageSeconds(s.archive_last_end ?? s.ingest_last_end ?? s.gateway_last_end ?? null, now);
}

export type StationState = { key: string; network: string; station: string; status: Freshness; age: number | null; streams: number; stopped: number; stopsAt: string | null; rootCause: string | null };

/** Per station (NET.STA): the worst of its streams. Derived (instrument code X, e.g. RSAM) and log streams are not counted. */
export function stationStates(report: HealthReport, now: number): Map<string, StationState> {
  const out = new Map<string, StationState>();
  for (const s of report.streams) {
    const p = parseSid(s.sid);
    if (!p || p.channel[1] === "X" || p.channel === "LOG") continue;
    const key = `${p.network}.${p.station}`;
    const st = streamState(s, now);
    const age = streamAge(s, now);
    const cur = out.get(key) ?? { key, network: p.network, station: p.station, status: "ok" as Freshness, age: null, streams: 0, stopped: 0, stopsAt: null, rootCause: null };
    cur.streams++;
    if (st === "stopped") cur.stopped++;
    cur.status = cur.streams === 1 ? st : worst([cur.status, st]);
    // The station is as fresh as its freshest stream.
    cur.age = cur.age === null ? age : age === null ? cur.age : Math.min(cur.age, age);
    if (s.stops_at && !cur.stopsAt) cur.stopsAt = s.stops_at;
    if (s.root_cause && !cur.rootCause) cur.rootCause = s.root_cause;
    out.set(key, cur);
  }
  return out;
}
