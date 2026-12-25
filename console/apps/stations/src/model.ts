/** A station as the operator sees it: registry, health service and device service joined. */
import { parseSid, sortFlags, worstSeverity, type HealthReport, type QcGps, type QcReport, type QcSoh, type RemoteAccessStatus, type SohSample, type StationRow, type StreamHealth, type TrackedIncident } from "@openkaldera/sdk";
import type { NetworkDocument, Site } from "@openkaldera/registry";
import { ageSeconds, classify, worst, type Freshness } from "@openkaldera/ui";

/** The agent's heartbeat. Never connected is unknown (grey), not stopped: nothing was expected yet. */
export function heartbeatState(row: StationRow, now: number): Freshness {
  if (row.status === "never_seen") return "unknown";
  return classify("heartbeat", ageSeconds(row.last_seen, now));
}

/** A stream's data state from the health service: stopped where it stops, else its archive age. */
export function dataState(s: StreamHealth, now: number): Freshness {
  if (s.stops_at) return "stopped";
  return classify("stream", ageSeconds(s.archive_last_end ?? s.ingest_last_end ?? s.gateway_last_end ?? null, now));
}

export type StationView = {
  code: string;
  site: Site | null;
  agent: StationRow | null;
  agentState: Freshness | null;
  streams: StreamHealth[];
  dataState: Freshness | null;
  /** Seconds since the newest archived sample of any of its streams. */
  dataAge: number | null;
  /** QC flags of its streams, most severe first, with the stream they are on. */
  flags: { sid: string; kind: string; severity: string; since: string; detail: string }[];
  /** fault → stopped, warning → late; information never raises the state (high amplitude is usually signal). */
  qualityState: Freshness | null;
  gps: QcGps | null;
  /** The latest state-of-health report: battery, temperature, mass positions. */
  soh: QcSoh | null;
  /** SOH flags, most severe first; a battery fault makes the station need action. */
  sohFlags: QcSoh["flags"];
  /** The worst SOH flag's state (ok without flags), or null without a report. */
  sohState: Freshness | null;
  /** An open incident on a radio link that this station is behind. */
  link: TrackedIncident | null;
  /** What the tile shows: the worst of data, agent and quality, or unknown when nothing is known. */
  state: Freshness;
};

/** Severity to the shared states. Information maps to ok: it is shown, but never as a problem. */
export function severityState(sev: string | null): Freshness | null {
  return sev === "fault" ? "stopped" : sev === "warning" ? "late" : sev === "info" ? "ok" : null;
}

/** The open link incident whose impact includes this station (by code, site id or NET.STA). */
export function linkIncident(report: HealthReport | undefined, ids: string[]): TrackedIncident | null {
  return report?.open.find((i) => i.root.kind === "link" && i.impacted.some((x) => x.kind === "station" && ids.includes(x.id))) ?? null;
}

/**
 * Every station known to any source, by station code: registry sites (not planned ones), agents, and stations
 * in the health report (derived RS and LOG streams are not counted as data).
 */
export function stationViews(doc: NetworkDocument | undefined, agents: StationRow[], report: HealthReport | undefined, now: number, qc?: QcReport): StationView[] {
  const codes = new Set<string>();
  const sites = new Map<string, Site>();
  for (const s of doc?.sites ?? []) {
    if (s.kind !== "station" || s.planned_only || !s.code) continue;
    sites.set(s.code, s);
    codes.add(s.code);
  }
  const byAgent = new Map(agents.map((a) => [a.station_id, a]));
  for (const a of agents) codes.add(a.station_id);
  const streams = new Map<string, StreamHealth[]>();
  for (const s of report?.streams ?? []) {
    const p = parseSid(s.sid);
    if (!p || p.location === "RS" || p.channel === "LOG") continue;
    streams.set(p.station, [...(streams.get(p.station) ?? []), s]);
    codes.add(p.station);
  }
  const qcFlags = new Map<string, StationView["flags"]>();
  for (const q of qc?.streams ?? []) {
    const p = parseSid(q.sid);
    if (!p) continue;
    qcFlags.set(p.station, [...(qcFlags.get(p.station) ?? []), ...q.flags.map((f) => ({ ...f, sid: q.sid }))]);
  }
  // The health service also carries QC warnings and information per stream; keep each flag once.
  for (const [code, list] of streams) {
    for (const h of list) for (const f of h.quality) {
      const cur = qcFlags.get(code) ?? [];
      if (!cur.some((x) => x.sid === h.sid && x.kind === f.kind)) qcFlags.set(code, [...cur, { ...f, sid: h.sid }]);
    }
  }
  const gpsBy = new Map((qc?.gps ?? []).map((g) => [g.station.split("_")[1] ?? g.station, g]));
  const sohBy = new Map((qc?.soh ?? []).map((x) => [x.station.split("_")[1] ?? x.station, x]));
  return [...codes].sort().map((code) => {
    const agent = byAgent.get(code) ?? null;
    const st = streams.get(code) ?? [];
    const agentState = agent ? heartbeatState(agent, now) : null;
    const dState = st.length ? worst(st.map((s) => dataState(s, now))) : null;
    const ages = st.map((s) => ageSeconds(s.archive_last_end ?? null, now)).filter((a): a is number => a !== null);
    const flags = sortFlags(qcFlags.get(code) ?? []);
    const qualityState = severityState(worstSeverity(flags));
    const site = sites.get(code) ?? null;
    const link = linkIncident(report, [code, ...(site ? [site.id, `${site.network_code}.${code}`] : [])]);
    const soh = sohBy.get(code) ?? null;
    const sohFlags = soh ? sortFlags(soh.flags) : [];
    // QC owns the limits (qc.SOHLimits): the state comes from its flags only, never from a copy of the rule here.
    const sohState = soh ? (severityState(worstSeverity(sohFlags)) ?? "ok") : null;
    // A signal that reports nothing (an agent that never connected) does not hide the ones that do.
    const known = [agentState, dState, qualityState, sohState].filter((x): x is Freshness => x !== null && x !== "unknown");
    return {
      code,
      site,
      flags,
      qualityState,
      gps: gpsBy.get(code) ?? null,
      soh,
      sohFlags,
      sohState,
      link,
      agent,
      agentState,
      streams: st,
      dataState: dState,
      dataAge: ages.length ? Math.min(...ages) : null,
      state: known.length ? worst(known) : "unknown",
    };
  });
}

export type Verdict = { status: Freshness; total: number; sending: number; agents: number; agentsUp: number; backlog: number };

export function verdict(views: StationView[]): Verdict {
  const withData = views.filter((v) => v.dataState !== null);
  const sending = withData.filter((v) => v.dataState === "ok" || v.dataState === "late").length;
  const agents = views.filter((v) => v.agent);
  const agentsUp = agents.filter((v) => v.agentState === "ok" || v.agentState === "late").length;
  const backlog = agents.reduce((s, v) => s + (v.agent?.pending_bytes ?? 0), 0);
  const states = views.map((v) => v.state);
  const status: Freshness = views.length === 0 ? "unknown" : states.includes("stopped") ? "stopped" : states.includes("late") ? "late" : states.includes("unknown") ? "late" : "ok";
  return { status, total: views.length, sending, agents: agents.length, agentsUp, backlog };
}

// ---- session history: heartbeat and backlog while the page is open --------------------------------

export type Sample = { at: number; state: Freshness; pending: number };
export const HISTORY_MS = 30 * 60_000;

export function appendSample(history: Sample[], s: Sample, windowMs = HISTORY_MS): Sample[] {
  const last = history[history.length - 1];
  const next = last && last.at === s.at ? history : [...history, s];
  return next.filter((x) => x.at >= s.at - windowMs);
}

/** Consecutive samples in the same state become one segment, from the first sample to the next change (or now). */
export function segments(history: Sample[], now: number): { start: number; end: number | null; state: Freshness }[] {
  const out: { start: number; end: number | null; state: Freshness }[] = [];
  for (const s of history) {
    const last = out[out.length - 1];
    if (last && last.state === s.state) continue;
    if (last) last.end = s.at;
    out.push({ start: s.at, end: null, state: s.state });
  }
  void now;
  return out;
}

// ---- state of health ------------------------------------------------------------------------

/** The battery's state from QC's battery-low flag (fault → stopped, warning → late); unknown without a reading. */
export function batteryState(soh: Pick<QcSoh, "battery_v" | "flags">): Freshness {
  if (soh.battery_v === null) return "unknown";
  return severityState(worstSeverity(soh.flags.filter((f) => f.kind === "battery-low"))) ?? "ok";
}

/**
 * A mass position's state against QC's limit, when the report carries it; null otherwise (the console has no
 * limit of its own, so it does not judge).
 */
export function massState(pct: number, limitPct: number | null | undefined): Freshness | null {
  if (limitPct === null || limitPct === undefined) return null;
  return Math.abs(pct) > limitPct ? "late" : "ok";
}

/** Mass positions in the usual component order (Z, N, E, then any others). */
export function massComponents(mass: Record<string, number>): { component: string; pct: number }[] {
  const order = ["Z", "N", "E"];
  return Object.entries(mass)
    .map(([component, pct]) => ({ component, pct }))
    .sort((a, b) => (order.indexOf(a.component) + 1 || 9) - (order.indexOf(b.component) + 1 || 9) || a.component.localeCompare(b.component));
}

/** At most `n` points, each the mean of its bucket, so a long history draws as a readable sparkline. */
export function downsample(samples: SohSample[], pick: (s: SohSample) => number | null, n = 180): (number | null)[] {
  if (samples.length <= n) return samples.map(pick);
  const out: (number | null)[] = [];
  const size = samples.length / n;
  for (let i = 0; i < n; i++) {
    const vals = samples.slice(Math.floor(i * size), Math.floor((i + 1) * size)).map(pick).filter((v): v is number => v !== null);
    out.push(vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);
  }
  return out;
}

// ---- segment files ---------------------------------------------------------------------------

export const HOUR_MS = 3600_000;

/** The window of the last `hours` complete hours: from the hour `hours` before the current one, to its start. */
export function hourWindow(now: number, hours: number): { from: string; to: string } {
  const to = Math.floor(now / HOUR_MS) * HOUR_MS;
  return { from: new Date(to - hours * HOUR_MS).toISOString(), to: new Date(to).toISOString() };
}

export type HourCell = { start: number; present: boolean };

/**
 * One cell per hour of the window, oldest first: present unless the completeness answer lists it as missing.
 * Missing times are compared as instants, so "…T19:00:00Z" and "…T19:00:00.000Z" match.
 */
export function hourCells(from: string, to: string, missing: string[], intervalMs = HOUR_MS): HourCell[] {
  const gone = new Set(missing.map((m) => Date.parse(m)));
  const out: HourCell[] = [];
  for (let t = Date.parse(from); t < Date.parse(to); t += intervalMs) out.push({ start: t, present: !gone.has(t) });
  return out;
}

/** Runs of missing hours, longest first, for the summary ("missing 19:00 to 23:00"). */
export function missingRuns(cells: HourCell[]): { start: number; end: number; hours: number }[] {
  const runs: { start: number; end: number; hours: number }[] = [];
  for (const c of cells) {
    const last = runs[runs.length - 1];
    if (c.present) continue;
    if (last && last.end === c.start) {
      last.end = c.start + HOUR_MS;
      last.hours++;
    } else runs.push({ start: c.start, end: c.start + HOUR_MS, hours: 1 });
  }
  return runs.sort((a, b) => b.hours - a.hours || a.start - b.start);
}

export const FULL_LOG_DURATIONS = [
  { id: "15m", ms: 15 * 60_000 },
  { id: "1h", ms: 3600_000 },
  { id: "2h", ms: 2 * 3600_000 },
] as const;
export type FullLogDuration = (typeof FULL_LOG_DURATIONS)[number]["id"];

/** Milliseconds left of a full-logs request, or null when there is none or it has ended. */
export function fullLogsLeft(req: { until: string } | null | undefined, now: number): number | null {
  if (!req) return null;
  const left = Date.parse(req.until) - now;
  return left > 0 ? left : null;
}

/** A countdown: "4:05", "1:02:09". */
export function countdown(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Remote access session lengths offered, in minutes. */
export const REMOTE_DURATIONS = [5, 15, 30, 60, 120] as const;

export type RemoteLive = "waiting" | "joining" | "connected" | "failed" | "refused";

/** Where the station is with a session: its heartbeat's state once it reports that session, else waiting for it. */
export function remoteLive(sessionId: string, status: RemoteAccessStatus | null | undefined): RemoteLive {
  if (!status || status.session_id !== sessionId || status.state === "off") return "waiting";
  return status.state;
}
