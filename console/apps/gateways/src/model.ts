/** Gateway states from the device service's reports. Rates come from differences between polls: there is no history API. */
import type { GatewayLink } from "@openkaldera/sdk";
import { parseSid, SEISMIC_INSTRUMENTS, type GatewayReport, type GatewayStatus } from "@openkaldera/sdk";
import { ageSeconds, classify, gatewayStreamFreshness, worst, type Freshness } from "@openkaldera/ui";

export type Condition = GatewayStatus["conditions"][number];

export const SCREAM_CONDITION = "ScreamConnected";
export const SEEDLINK_CONDITION = "SeedLinkConnected";
export const UPLINK_CONDITION = "PlatformReachable";
/** Conditions that summarize the gateway's sources; each is present only when the gateway has a source of its kind. */
export const SOURCE_CONDITIONS = [SCREAM_CONDITION, SEEDLINK_CONDITION];

export const SCREAM = "scream";
export const SEEDLINK = "seedlink";
export type SourceStatus = GatewayStatus["sources"][number];

export function condition(r: GatewayReport, type: string): Condition | undefined {
  return r.status.conditions.find((c) => c.type === type);
}

/** A link's state from its condition. A gateway that stopped reporting tells us nothing current: unknown. */
export function linkState(r: GatewayReport, type: string, now: number): Freshness {
  if (reportState(r, now) === "stopped") return "unknown";
  const c = condition(r, type);
  if (!c) return "unknown";
  return c.status ? "ok" : "stopped";
}

/** Whether the gateway reads its sources: the worst of its source conditions, unknown when it reports none. */
export function acquisitionState(r: GatewayReport, now: number): Freshness {
  const present = SOURCE_CONDITIONS.filter((type) => condition(r, type));
  return present.length ? worst(present.map((type) => linkState(r, type, now))) : "unknown";
}

/** The report itself: the device service marks a gateway offline after 30 s without a push. */
export function reportState(r: GatewayReport, now: number): Freshness {
  if (!r.online) return "stopped";
  return classify("gatewayReport", ageSeconds(r.received_at, now));
}

/**
 * A gateway's overall state: stopped when it stopped reporting or cannot read its sources (data is not being
 * collected); late when it cannot reach the platform (data is buffered, not lost) or has a backlog.
 */
export function gatewayState(r: GatewayReport, now: number): Freshness {
  const report = reportState(r, now);
  if (report === "stopped") return "stopped";
  const uplink = linkState(r, UPLINK_CONDITION, now);
  const others = r.status.conditions.filter((c) => !SOURCE_CONDITIONS.includes(c.type) && c.type !== UPLINK_CONDITION && !c.status);
  return worst([
    report,
    acquisitionState(r, now),
    uplink === "stopped" ? "late" : uplink,
    others.length > 0 ? "late" : "ok",
    r.status.buffer_pending_bytes > 1_000_000 ? "late" : "ok",
  ]);
}

/** A source's link from the gateway: connected or not, late while Scream! blocks wait for recovery. */
export function sourceState(r: GatewayReport, s: SourceStatus, now: number): Freshness {
  if (reportState(r, now) === "stopped") return "unknown";
  if (!s.connected) return "stopped";
  return s.pending_recovery > 0 ? "late" : "ok";
}

/** Scream! blocks waiting to be re-requested, over all the gateway's sources. */
export function pendingRecovery(r: GatewayReport): number {
  return r.status.sources.reduce((n, s) => n + s.pending_recovery, 0);
}

// ---- topology --------------------------------------------------------------------------------------

export type LinkNote = { kind: "condition"; reason: string; layer: string } | { kind: "recovery"; count: number } | { kind: "backlog"; bytes: number } | null;
export type TopoNode = { id: string; kind: "server" | "gateway" | "ingest"; sourceKind?: string; column: number; name: string; detail: string; status: Freshness; gatewayId?: string };
export type TopoLink = { from: string; to: string; status: Freshness; note: LinkNote };

const serverNode = (addr: string) => `server:${addr}`;

/**
 * Acquisition servers → gateways → platform ingest. One server node per distinct source address (any kind), so
 * gateways sharing a server and gateways reading several both lay out. Source links follow the source's own
 * health and carry the failed condition's reason or pending recovery; uplinks follow PlatformReachable and carry
 * the backlog.
 */
export function topology(reports: GatewayReport[], now: number): { nodes: TopoNode[]; links: TopoLink[] } {
  const nodes: TopoNode[] = [];
  const links: TopoLink[] = [];
  const servers = new Map<string, { r: GatewayReport; s: SourceStatus }[]>();
  for (const r of reports) for (const s of r.status.sources) servers.set(s.addr, [...(servers.get(s.addr) ?? []), { r, s }]);
  for (const [addr, list] of [...servers.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const states = list.map(({ r, s }) => sourceState(r, s, now));
    // The server is reachable if any gateway reaches it; unknown if no gateway can tell.
    const status: Freshness = states.some((x) => x === "ok" || x === "late") ? "ok" : states.every((x) => x === "unknown") ? "unknown" : "stopped";
    const name = list.find(({ s }) => s.name)?.s.name ?? "";
    nodes.push({ id: serverNode(addr), kind: "server", sourceKind: list[0]!.s.kind, column: 0, name, detail: addr, status });
  }
  for (const r of [...reports].sort((a, b) => a.id.localeCompare(b.id))) {
    const gid = `gw:${r.id}`;
    nodes.push({ id: gid, kind: "gateway", column: 1, name: r.id, detail: r.status.sources.map((s) => s.addr).join(", "), status: gatewayState(r, now), gatewayId: r.id });
    for (const s of r.status.sources) {
      const state = sourceState(r, s, now);
      const c = sourceCondition(r, s);
      links.push({
        from: serverNode(s.addr),
        to: gid,
        status: state,
        note:
          state === "stopped"
            ? { kind: "condition", reason: (c && !c.status && c.reason) || s.message, layer: (c && c.layer) || "acquisition" }
            : s.pending_recovery > 0
              ? { kind: "recovery", count: s.pending_recovery }
              : null,
      });
    }
    const up = condition(r, UPLINK_CONDITION);
    const uState = linkState(r, UPLINK_CONDITION, now);
    const backlog = r.status.buffer_pending_bytes;
    links.push({
      from: gid,
      to: "ingest",
      status: uState === "ok" && backlog > 1_000_000 ? "late" : uState,
      note: up && !up.status ? { kind: "condition", reason: up.reason || up.type, layer: up.layer } : backlog > 0 ? { kind: "backlog", bytes: backlog } : null,
    });
  }
  const uplinks = links.filter((l) => l.to === "ingest").map((l) => l.status);
  nodes.push({ id: "ingest", kind: "ingest", column: 2, name: "", detail: "", status: uplinks.includes("ok") ? "ok" : uplinks.length === 0 ? "unknown" : worst(uplinks) });
  return { nodes, links };
}

/** The condition that summarizes a source's kind, when it names this source's server or is the only one. */
function sourceCondition(r: GatewayReport, s: SourceStatus): Condition | undefined {
  const c = condition(r, s.kind === SEEDLINK ? SEEDLINK_CONDITION : SCREAM_CONDITION);
  if (!c) return undefined;
  return !c.cause || c.cause === `acquisitionServers/${s.addr}` || r.status.sources.filter((x) => x.kind === s.kind).length === 1 ? c : undefined;
}

// ---- problems and verdict --------------------------------------------------------------------------

export type Problem = { gatewayId: string; type: string; reason: string; cause: string; layer: string; message: string; since: string };

/** Every false condition, and every gateway that stopped reporting, most recent first. */
export function problems(reports: GatewayReport[], now: number): Problem[] {
  const out: Problem[] = [];
  for (const r of reports) {
    if (reportState(r, now) === "stopped") out.push({ gatewayId: r.id, type: "Report", reason: "NotReporting", cause: `gateways/${r.id}`, layer: "acquisition", message: "", since: r.received_at });
    for (const c of r.status.conditions) if (!c.status) out.push({ gatewayId: r.id, type: c.type, reason: c.reason, cause: c.cause, layer: c.layer, message: c.message, since: c.since });
  }
  return out.sort((a, b) => b.since.localeCompare(a.since));
}

export type Verdict = { status: Freshness; online: number; total: number; readingFrom: number; backlogBytes: number; problems: number };

export function verdict(reports: GatewayReport[], now: number): Verdict {
  const online = reports.filter((r) => reportState(r, now) !== "stopped").length;
  const readingFrom = reports.filter((r) => acquisitionState(r, now) === "ok").length;
  const backlogBytes = reports.reduce((s, r) => s + (reportState(r, now) === "stopped" ? 0 : r.status.buffer_pending_bytes), 0);
  const states = reports.map((r) => gatewayState(r, now));
  // Redundancy: one healthy gateway still collects everything, so a single failure is "late", not "stopped".
  const status: Freshness =
    reports.length === 0 ? "unknown" : states.every((s) => s === "stopped") ? "stopped" : states.some((s) => s !== "ok") ? "late" : "ok";
  return { status, online, total: reports.length, readingFrom, backlogBytes, problems: problems(reports, now).length };
}

/**
 * A stream as of its gateway's report. The report is a snapshot taken at received_at, so the stream's age is
 * measured there (received_at − last_arrival), not against the browser's clock: a report polled a few seconds
 * late must not make every stream look late. How old the report itself is, is reportState's job.
 */
export function streamFreshness(r: GatewayReport, s: GatewayStatus["streams"][number]): Freshness {
  return gatewayStreamFreshness(ageSeconds(s.last_arrival, Date.parse(r.received_at)), s.latency_seconds);
}

/** Each stream with its freshness; unknown for all while the gateway itself is stopped. */
export function streamStates(r: GatewayReport, now: number) {
  const stopped = gatewayState(r, now) === "stopped" && !r.online;
  return r.status.streams.map((s) => ({ s, state: stopped ? ("unknown" as Freshness) : streamFreshness(r, s) }));
}

// ---- coverage matrix -------------------------------------------------------------------------------

export type CoveragePart = { gatewayId: string; status: Freshness; stream: GatewayStatus["streams"][number] | null };
export type CoverageCell = { sid: string; code: string; parts: CoveragePart[]; missingOn: string[]; status: Freshness };
export type Coverage = {
  rows: { key: string; network: string; station: string }[];
  columns: string[];
  cells: Map<string, CoverageCell>;
  gateways: string[];
  /** Streams that belong to one gateway by design (its canary and diagnostic streams), kept out of the grid. */
  perGateway: { gatewayId: string; sid: string; status: Freshness; arrival: string }[];
};

/**
 * A gateway's own stream: not seismic (instrument not H, L, N or G) and seen on that gateway only, like the
 * end-to-end canary each gateway injects. Comparing it across gateways would flag it "missing" on the others.
 */
function ownStream(sid: string, seenOn: number): boolean {
  const p = parseSid(sid);
  return seenOn === 1 && !!p && p.channel.length === 3 && !SEISMIC_INSTRUMENTS.has(p.channel[1]!);
}

const COMPONENT_ORDER = (cha: string) => {
  const i = "ZNE".indexOf(cha.at(-1) ?? "");
  return i < 0 ? 3 : i;
};

/**
 * Stations × channels, one cell per stream with one part per gateway. A stream that one gateway has and another
 * lacks is "unknown" on the gateway that lacks it, and the cell lists where it is missing. Columns are
 * LOC.CHA, verticals first.
 */
export function coverage(reports: GatewayReport[], now: number): Coverage {
  const gateways = reports.map((r) => r.id).sort();
  const bySid = new Map<string, Map<string, GatewayStatus["streams"][number]>>();
  for (const r of reports) for (const s of r.status.streams) {
    if (!bySid.has(s.sid)) bySid.set(s.sid, new Map());
    bySid.get(s.sid)!.set(r.id, s);
  }
  const rows = new Map<string, { key: string; network: string; station: string }>();
  const columns = new Set<string>();
  const cells = new Map<string, CoverageCell>();
  const perGateway: Coverage["perGateway"] = [];
  for (const [sid, per] of bySid) {
    if (reports.length > 1 && ownStream(sid, per.size)) {
      const [gatewayId, s] = [...per.entries()][0]!;
      // Canaries arrive every few seconds, so the general stream thresholds apply, not the per-second ones.
      const r = reports.find((x) => x.id === gatewayId)!;
      perGateway.push({ gatewayId, sid, status: reportState(r, now) === "stopped" ? "unknown" : classify("stream", ageSeconds(s.last_arrival, Date.parse(r.received_at))), arrival: s.last_arrival });
      continue;
    }
    const p = parseSid(sid);
    const network = p?.network ?? "";
    const station = p?.station ?? sid;
    const key = p ? `${network}.${station}` : sid;
    const col = p ? `${p.location ? `${p.location}.` : ""}${p.channel}` : "?";
    rows.set(key, { key, network, station });
    columns.add(col);
    const parts: CoveragePart[] = gateways.map((g) => {
      const s = per.get(g) ?? null;
      const r = reports.find((x) => x.id === g)!;
      const status: Freshness = !s || reportState(r, now) === "stopped" ? "unknown" : streamFreshness(r, s);
      return { gatewayId: g, status, stream: s };
    });
    const missingOn = parts.filter((x) => !x.stream).map((x) => x.gatewayId);
    // The stream is as good as its best copy: the archive dedupes the gateways' uploads.
    const order: Freshness[] = ["ok", "late", "stopped", "unknown"];
    const best = order.find((o) => parts.some((x) => x.status === o)) ?? "unknown";
    cells.set(`${key}|${col}`, { sid, code: p?.code ?? sid, parts, missingOn, status: best });
  }
  return {
    rows: [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)),
    columns: [...columns].sort((a, b) => COMPONENT_ORDER(a) - COMPONENT_ORDER(b) || a.localeCompare(b)),
    cells,
    gateways,
    perGateway: perGateway.sort((a, b) => a.gatewayId.localeCompare(b.gatewayId)),
  };
}

// ---- rates from polls: shared with the situation board, in @openkaldera/sdk (rates.ts) -----------------

export { appendPoll, rates, RATE_WINDOW_MS, sawRestart, type Poll } from "@openkaldera/sdk";

// ---- counters, explained ---------------------------------------------------------------------------

export const COUNTER_GROUPS: { key: "received" | "upload" | "integrity" | "other"; counters: string[] }[] = [
  { key: "received", counters: ["packets_live", "packets_recovered", "duplicate_live", "status_blocks", "other_blocks", "unmapped_blocks", "canary_records"] },
  { key: "upload", counters: ["records_buffered", "records_uploaded", "upload_failures"] },
  { key: "integrity", counters: ["gaps_detected", "blocks_lost", "decode_errors", "sequence_resets", "reconnects"] },
];

export function groupCounters(counters: Record<string, number>): { key: string; items: [string, number][] }[] {
  const known = new Set(COUNTER_GROUPS.flatMap((g) => g.counters));
  const groups = COUNTER_GROUPS.map((g) => ({ key: g.key as string, items: g.counters.filter((c) => c in counters).map((c) => [c, counters[c]!] as [string, number]) }));
  const other = Object.entries(counters).filter(([k]) => !known.has(k)).sort(([a], [b]) => a.localeCompare(b));
  if (other.length) groups.push({ key: "other", items: other });
  return groups.filter((g) => g.items.length > 0);
}

// ---- stream mapping --------------------------------------------------------------------------

/**
 * A source stream and the platform stream it becomes, as the registry holds it. Scream! names a stream by
 * system_id and stream_id, SeedLink by network, station, location ("" when blank) and channel.
 */
export type StreamCodes = { system_id?: string; stream_id?: string; network?: string; station?: string; location?: string; channel?: string };
export type MappedStream = StreamCodes & { sid: string };

const SID_RE = /^FDSN:[A-Z0-9]{1,8}_[A-Z0-9]{1,8}_[A-Z0-9-]{0,8}_[A-Z0-9]_[A-Z0-9]{1,3}_[A-Z0-9]{1,3}$/;

/** Whether a value is a FDSN Source Identifier the gateway will accept (the registry checks it again). */
export function isSid(v: string): boolean {
  return SID_RE.test(v);
}

const up = (v: string | undefined) => (v ?? "").trim().toUpperCase();
const loc = (v: string | undefined) => (up(v) === "--" ? "" : up(v));

/** A stream's name within its source: SYS/STR for Scream!, NET.STA.LOC.CHA for SeedLink. */
export function streamKey(kind: string, s: StreamCodes): string {
  return kind === SEEDLINK ? `${up(s.network)}.${up(s.station)}.${loc(s.location)}.${up(s.channel)}` : `${up(s.system_id)}/${up(s.stream_id)}`;
}

/** Only the codes of the source's kind, uppercased, with a "--" location as blank: what the registry is sent. */
export function normalizeStream(kind: string, s: MappedStream): MappedStream {
  return kind === SEEDLINK
    ? { network: up(s.network), station: up(s.station), location: loc(s.location), channel: up(s.channel), sid: s.sid.trim() }
    : { system_id: up(s.system_id), stream_id: up(s.stream_id), sid: s.sid.trim() };
}

/** The mapping with one stream added, or its SID replaced when the stream is already there; kept sorted. */
export function withStream(kind: string, streams: readonly MappedStream[], s: MappedStream): MappedStream[] {
  const next = normalizeStream(kind, s);
  const k = streamKey(kind, next);
  return [...streams.map((x) => normalizeStream(kind, x)).filter((x) => streamKey(kind, x) !== k), next].sort((a, b) => streamKey(kind, a).localeCompare(streamKey(kind, b)));
}

export function withoutStream(kind: string, streams: readonly MappedStream[], key: string): MappedStream[] {
  return streams.filter((x) => streamKey(kind, x) !== key).map((x) => normalizeStream(kind, x));
}

const SEED = { network: /^[A-Z0-9]{1,2}$/, station: /^[A-Z0-9]{1,5}$/, location: /^([A-Z0-9]{2}|--)?$/, channel: /^[A-Z0-9]{3}$/ };
const SCREAM_ID = /^[A-Z0-9]{1,8}$/;

/** Whether a stream's codes are complete and well formed for its source's kind. */
export function validCodes(kind: string, s: StreamCodes): boolean {
  if (kind === SEEDLINK) return SEED.network.test(up(s.network)) && SEED.station.test(up(s.station)) && SEED.location.test(up(s.location)) && SEED.channel.test(up(s.channel));
  return SCREAM_ID.test(up(s.system_id)) && SCREAM_ID.test(up(s.stream_id));
}

/** The FDSN SID of SEED codes: the channel's band, source and subsource each become a part. */
export function fdsnSid(s: StreamCodes): string {
  const cha = up(s.channel);
  if (cha.length !== 3) return "";
  const sid = `FDSN:${up(s.network)}_${up(s.station)}_${loc(s.location)}_${cha[0]}_${cha[1]}_${cha[2]}`;
  return isSid(sid) ? sid : "";
}

/**
 * A likely SID for an unmapped stream. SeedLink streams carry their SEED codes, so theirs is the FDSN SID built
 * from them. A Scream! stream takes it from the streams already mapped on the same digitiser: a data stream takes
 * a sibling's channel with its own component (the stream ID's fifth character), a status stream (ending in 00) the
 * sibling station's log stream. Empty when nothing fits or the SID is taken.
 */
export function suggestSid(kind: string, streams: readonly MappedStream[], u: StreamCodes): string {
  if (kind === SEEDLINK) return fdsnSid(u);
  const systemId = up(u.system_id);
  const streamId = up(u.stream_id);
  const siblings = streams.filter((x) => up(x.system_id) === systemId && isSid(x.sid));
  const parts = (sid: string) => sid.slice(5).split("_");
  if (streamId.endsWith("00")) {
    const s = siblings[0];
    if (!s) return "";
    const [net, sta] = parts(s.sid);
    return `FDSN:${net}_${sta}__L_O_G`;
  }
  const data = siblings.find((x) => !x.sid.endsWith("_L_O_G"));
  const component = streamId.charAt(4);
  if (!data || !/^[A-Z0-9]$/.test(component)) return "";
  const p = parts(data.sid);
  p[p.length - 1] = component;
  const sid = `FDSN:${p.join("_")}`;
  return streams.some((x) => x.sid === sid) ? "" : sid;
}

/** The unmapped streams the gateway saw on one source; an entry without a source belongs to its Scream! source. */
export function unmappedOf(r: GatewayReport, source: { id: string; kind: string }): GatewayStatus["unmapped"] {
  return r.status.unmapped.filter((u) => u.source === source.id || (!u.source && source.kind === SCREAM));
}

// ---- SeedLink requests -----------------------------------------------------------------------

const STATION_RE = /^[A-Z0-9]{1,2}_[A-Z0-9]{1,5}$/;
const SELECT_RE = /^!?[A-Z0-9?-]{1,5}(\.[A-Z?])?$/;
export const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Codes typed as one text, separated by commas or spaces, uppercased. */
export function splitCodes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
}

/** The first thing wrong with a SeedLink request, or null. */
export function seedlinkProblem(req: { stations: string[]; select: string[]; begin: string }): "stationsEmpty" | "stationsInvalid" | "selectInvalid" | "beginInvalid" | null {
  if (req.stations.length === 0) return "stationsEmpty";
  if (!req.stations.every((s) => STATION_RE.test(s))) return "stationsInvalid";
  if (!req.select.every((s) => SELECT_RE.test(s))) return "selectInvalid";
  if (req.begin && Number.isNaN(Date.parse(req.begin))) return "beginInvalid";
  return null;
}

/** A datetime-local value read as UTC, to RFC 3339; empty stays empty. */
export function beginFromInput(v: string): string {
  if (!v) return "";
  const iso = `${v.length === 16 ? `${v}:00` : v}Z`;
  return Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().replace(".000Z", "Z");
}

/** An RFC 3339 time as a datetime-local value in UTC. */
export function beginToInput(v: string): string {
  const t = Date.parse(v);
  return Number.isNaN(t) ? "" : new Date(t).toISOString().slice(0, 16);
}

/**
 * Whether the gateway runs the registry's mapping: applied when it reports the version the registry gives it now,
 * pending until it does, and unregistered when the registry has no such gateway.
 */
export function mappingState(r: GatewayReport): "applied" | "pending" | "unregistered" {
  if (!r.desired_version) return "unregistered";
  return r.status.desired_version === r.desired_version ? "applied" : "pending";
}

// ---- radio links ---------------------------------------------------------------------------

/** A probed link's state: the far end answers (ok) or not (stopped). Values are shown, not judged here. */
export function probeState(l: GatewayLink): Freshness {
  return l.up ? "ok" : "stopped";
}

/**
 * Loss as a percentage. The API sends a fraction from 0 to 1 (the failed share of the last 30 probes); any other
 * value is shown as it converts, so a bad value is visible instead of silently reinterpreted.
 */
export function lossPercent(loss: number | null): number | null {
  if (loss === null || !Number.isFinite(loss)) return null;
  return loss * 100;
}

/** Links down first, then by id. */
export function sortLinks(links: GatewayLink[]): GatewayLink[] {
  return [...links].sort((a, b) => Number(a.up) - Number(b.up) || a.link_id.localeCompare(b.link_id));
}

export type LinkSample = { at: number; rtt: Record<string, number | null> };

/** Appends one poll's RTTs, keeping the last `windowMs`; a repeated report time is not a new sample. */
export function appendLinkSample(history: LinkSample[], s: LinkSample, windowMs = 30 * 60_000): LinkSample[] {
  const last = history[history.length - 1];
  if (last && last.at === s.at) return history;
  return [...history, s].filter((x) => x.at >= s.at - windowMs);
}
