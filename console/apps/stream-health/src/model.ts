/** Stream health: where each stream stops between gateway, ingest and archive, and the layer at fault. */
import { HOPS, parseSid, sortFlags, worstSeverity, type Hop, type HealthReport, type QcReport, type StreamHealth, type TrackedIncident } from "@openkaldera/sdk";
import { ageSeconds, classify, worst, type Freshness } from "@openkaldera/ui";

export const LAYERS = ["field-infrastructure", "connectivity", "acquisition", "streams", "data-services", "applications"] as const;

export function hopEnd(s: StreamHealth, hop: Hop): string | null {
  return (hop === "gateway" ? s.gateway_last_end : hop === "ingest" ? s.ingest_last_end : s.archive_last_end) ?? null;
}

export type HopPart = { hop: Hop; status: Freshness; age: number | null; end: string | null };

/**
 * One state per hop. The hop where the health service says the stream stops is stopped; the hops after it are
 * unknown (they are behind because of it, not broken themselves); the hops before it, and every hop of a stream
 * that does not stop, are aged by their newest sample. Ages are measured at the report's time, so a report
 * fetched a little late does not age every stream.
 */
export function hopParts(s: StreamHealth, at: number): HopPart[] {
  const stop = s.stops_at ? HOPS.indexOf(s.stops_at) : -1;
  return HOPS.map((hop, i) => {
    const end = hopEnd(s, hop);
    const age = ageSeconds(end, at);
    const status: Freshness = stop >= 0 && i === stop ? "stopped" : stop >= 0 && i > stop ? "unknown" : classify("stream", age);
    return { hop, status, age, end };
  });
}

/** A stream's own state: stopped when it stops anywhere, otherwise the worst of its hops. */
export function streamStatus(s: StreamHealth, at: number): Freshness {
  if (s.stops_at) return "stopped";
  return worst(hopParts(s, at).map((p) => p.status));
}

export type Matrix = {
  rows: { key: string; network: string; station: string }[];
  columns: string[];
  cells: Map<string, StreamHealth>;
};

const COMPONENT = (col: string) => {
  const i = "ZNE".indexOf(col.at(-1) ?? "");
  return i < 0 ? 3 : i;
};

/** Stations × LOC.CHA. Verticals first, then N and E, then the rest (derived and log channels). */
export function matrixOf(report: HealthReport): Matrix {
  const rows = new Map<string, { key: string; network: string; station: string }>();
  const columns = new Set<string>();
  const cells = new Map<string, StreamHealth>();
  for (const s of report.streams) {
    const p = parseSid(s.sid);
    const key = p ? `${p.network}.${p.station}` : s.sid;
    const col = p ? `${p.location ? `${p.location}.` : ""}${p.channel}` : "?";
    rows.set(key, { key, network: p?.network ?? "", station: p?.station ?? s.sid });
    columns.add(col);
    cells.set(`${key}|${col}`, s);
  }
  return {
    rows: [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)),
    columns: [...columns].sort((a, b) => COMPONENT(a) - COMPONENT(b) || a.localeCompare(b)),
    cells,
  };
}

export type Rung = { layer: string; incidents: TrackedIncident[]; status: Freshness };

/** The fault ladder: every layer, bottom up, with the open incidents rooted in it (oldest first). */
export function ladder(report: HealthReport): Rung[] {
  return LAYERS.map((layer) => {
    const incidents = report.open.filter((i) => i.root.layer === layer).sort((a, b) => a.opened_at.localeCompare(b.opened_at));
    return { layer, incidents, status: incidents.length > 0 ? ("stopped" as Freshness) : ("ok" as Freshness) };
  });
}

export type Verdict = { status: Freshness; total: number; arriving: number; stopped: number; late: number; byHop: Record<Hop, number>; lowest: string | null };

/** How many streams reach the archive, how many stop (and where), how many are late. */
export function verdict(report: HealthReport, at: number): Verdict {
  const byHop: Record<Hop, number> = { gateway: 0, ingest: 0, archive: 0 };
  let stopped = 0;
  let late = 0;
  for (const s of report.streams) {
    const st = streamStatus(s, at);
    if (s.stops_at) byHop[s.stops_at]++;
    if (st === "stopped" || st === "unknown") stopped++;
    else if (st === "late") late++;
  }
  const total = report.streams.length;
  const lowest = ladder(report).find((r) => r.incidents.length > 0)?.layer ?? null;
  const status: Freshness = total === 0 ? "unknown" : stopped > 0 ? "stopped" : late > 0 || report.open.length > 0 ? "late" : "ok";
  return { status, total, arriving: total - stopped, stopped, late, byHop, lowest };
}

export type StreamFlag = { kind: string; severity: string; since: string; detail: string };

/**
 * A stream's quality flags, most severe first: the health report's `quality` (warnings and
 * information on streams whose data arrives) joined with the QC service's flags (which also carry faults),
 * each kind once.
 */
export function streamFlags(s: StreamHealth, qc?: QcReport): StreamFlag[] {
  const out = new Map<string, StreamFlag>();
  for (const f of qc?.streams.find((q) => q.sid === s.sid)?.flags ?? []) out.set(f.kind, f);
  for (const f of s.quality) if (!out.has(f.kind)) out.set(f.kind, f);
  return sortFlags([...out.values()]);
}

/** The corner mark for a cell: its most severe flag. */
export function flagNote(flags: StreamFlag[]): "fault" | "warning" | "info" | null {
  return worstSeverity(flags);
}

/** Streams with at least one fault, warning and information flag, for the verdict and legend. */
export function flagCounts(report: HealthReport, qc?: QcReport): { fault: number; warning: number; info: number } {
  const c = { fault: 0, warning: 0, info: 0 };
  for (const s of report.streams) {
    const w = flagNote(streamFlags(s, qc));
    if (w) c[w]++;
  }
  return c;
}
