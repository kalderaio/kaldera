/** The twin's answers, computed from the sources and the preview history. */
import { resourceName } from "@openkaldera/sdk";
import type { Change, Condition, Forecast, Impact, Metrics, NodeState, Prediction, Reported, Snapshot, Timeline, TwinGraph, TwinSummary } from "../api/schemas";
import { CONDITION_CHAR, stateAt, type StateChange } from "../model/asof";
import { areaByQuality, coverageCells, eventEffect, gridAround, type LonLat } from "../model/coverage";
import { actBy, daily, forecastSeries } from "../model/forecast";
import { buildGraph, gatewayId, hostId, stationOfSid } from "../model/graph";
import { propagate } from "../model/impact";
import { loadEvents, loadIncidents, loadMaintenance, loadRegistryChanges, loadSources, type Sources } from "./sources";
import { buildHistory, DAY, HOUR, HOURS, hourIndex, hourTime, type History, type Limits } from "./synth";

export type World = { graph: TwinGraph; history: History; sources: Sources; live: Map<string, NodeState>; now: number };

let cached: { key: string; world: World } | null = null;

export async function world(now = Date.now()): Promise<World> {
  const sources = await loadSources();
  const agents = sources.devices.filter((d) => d.agent_version || d.status !== "never_seen");
  const graph = buildGraph(sources.doc, sources.gateways, sources.devices.map((d) => ({ station_id: d.station_id, channels: d.channels.map((c) => c.id) })), new Date(now).toISOString());
  const key = `${Math.floor(now / HOUR)}|${graph.nodes.map((n) => n.id).join(",")}|${agents.map((a) => a.station_id).join(",")}`;
  if (cached?.key === key) return { ...cached.world, sources, live: liveStates(cached.world.graph, sources, cached.world.history), now };
  const limits: Partial<Limits> = {};
  const l = sources.qc?.limits;
  if (l?.battery_warning_v) limits.battery_warning_v = l.battery_warning_v;
  if (l?.battery_fault_v) limits.battery_fault_v = l.battery_fault_v;
  if (l?.mass_position_warning_pct) limits.mass_warning_pct = l.mass_position_warning_pct;
  const history = buildHistory(graph, {
    now,
    agentStations: agents.map((a) => a.station_id).filter((s) => graph.nodes.some((n) => n.id === s)),
    agentVersions: Object.fromEntries(agents.map((a) => [a.station_id, a.agent_version])),
    configVersions: Object.fromEntries(agents.map((a) => [a.station_id, a.desired_version])),
    limits,
  });
  const w: World = { graph, history, sources, live: liveStates(graph, sources, history), now };
  cached = { key, world: w };
  return w;
}

export const resetWorld = () => {
  cached = null;
};

const EMPTY: Metrics = { battery_v: null, temperature_c: null, latency_s: null, completeness_pct: null, mass_max_pct: null, rtt_ms: null, loss_pct: null, storage_pct: null, noise_db: null };
const CHAR: Record<string, Condition> = { o: "ok", d: "degraded", x: "down", u: "unknown", p: "planned" };

function reportedAt(h: History, st: string, i: number, which: "desired" | "reported", channels: string[], intervalMs: number): Reported | null {
  const c = h.config.get(st);
  if (!c) return null;
  return { agent_version: c.agent[i] ?? "", config_version: c[which][i] ?? 0, sample_interval_ms: intervalMs, channels };
}

/** One node's state at hour i of the history. */
export function stateAtHour(w: Pick<World, "graph" | "history" | "sources">, id: string, i: number): NodeState {
  const h = w.history;
  const n = w.graph.nodes.find((x) => x.id === id);
  const condition = CHAR[h.conditions.get(id)?.[i] ?? "u"] ?? "unknown";
  const m: Metrics = { ...EMPTY };
  if (n?.kind === "station") {
    m.battery_v = h.battery.get(id)?.[i] ?? null;
    m.temperature_c = h.temperature.get(id)?.[i] ?? null;
    m.latency_s = condition === "down" ? null : h.latency.get(id)?.[i] ?? null;
    m.completeness_pct = condition === "down" ? 0 : condition === "degraded" ? 97.5 : 100;
    const mass = h.mass.get(id);
    m.mass_max_pct = mass ? Math.max(...Object.values(mass).map((s) => Math.abs(s[i] ?? 0))) : null;
    m.storage_pct = h.storage.get(id)?.[i] ?? null;
  } else if (n?.kind === "link") {
    m.rtt_ms = condition === "down" ? null : h.rtt.get(id)?.[i] ?? null;
    m.loss_pct = condition === "down" ? 100 : h.loss.get(id)?.[i] ?? null;
  } else if (n?.kind === "host") {
    m.storage_pct = h.storage.get(id)?.[i] ?? null;
  }
  const dev = w.sources.devices.find((d) => d.station_id === id);
  const channels = dev?.channels.map((c) => c.id) ?? [];
  return {
    id,
    condition,
    reasons: h.reasons.get(id)?.[i] ?? [],
    metrics: n && ["station", "link", "host"].includes(n.kind) ? m : null,
    reported: n?.kind === "station" ? reportedAt(h, id, i, "reported", channels, dev?.sample_interval_ms ?? 0) : null,
    desired: n?.kind === "station" ? reportedAt(h, id, i, "desired", channels, dev?.sample_interval_ms ?? 0) : null,
  };
}

/** The state now, from the platform's live sources where they answer, the history's last hour where not. */
export function liveStates(g: TwinGraph, s: Sources, h: History): Map<string, NodeState> {
  const last = HOURS - 1;
  const base = new Map(g.nodes.map((n) => [n.id, stateAtHour({ graph: g, history: h, sources: s }, n.id, last)]));
  if (!s.live) return base;

  const roots = new Map<string, string>();
  const probes = new Map(s.gateways.flatMap((gw) => gw.links.map((l) => [l.link_id, l] as const)));
  for (const gw of s.gateways) if (!gw.online && g.nodes.some((n) => n.id === gatewayId(gw.id))) roots.set(gatewayId(gw.id), "gateway-offline");
  for (const [id, p] of probes) if (!p.up && g.nodes.some((n) => n.id === id)) roots.set(id, "link-down");
  const stopped = new Map((s.health?.streams ?? []).map((x) => [x.sid, !!x.stops_at]));
  const own = new Map<string, string[]>();
  for (const n of g.nodes.filter((x) => x.kind === "station")) {
    const known = n.channels.filter((c) => stopped.has(c));
    const out = known.filter((c) => stopped.get(c));
    if (known.length > 0 && out.length === known.length) roots.set(n.id, "no-data");
    else if (out.length > 0) own.set(n.id, [...(own.get(n.id) ?? []), "streams-stopped"]);
  }
  const fx = propagate(g, roots.keys());
  const soh = new Map((s.qc?.soh ?? []).map((x) => [x.station.split("_").pop()!, x]));
  const gps = new Map((s.qc?.gps ?? []).map((x) => [x.station.split("_").pop()!, x]));
  const qcFlags = new Map<string, string[]>();
  for (const st of s.qc?.streams ?? []) {
    const code = stationOfSid(st.sid);
    for (const f of st.flags) if (f.severity === "fault" || f.severity === "warning") qcFlags.set(code, [...(qcFlags.get(code) ?? []), `qc:${f.kind}`]);
  }

  const out = new Map<string, NodeState>();
  for (const n of g.nodes) {
    const prev = base.get(n.id)!;
    const e = fx.get(n.id);
    let condition: Condition = "ok";
    let reasons: string[] = [];
    if (e?.effect === "down") {
      condition = "down";
      reasons = e.path.length === 1 ? [roots.get(n.id) ?? "down"] : [`upstream:${e.path[e.path.length - 1]}`];
    } else if (e?.effect === "degraded") {
      condition = "degraded";
      reasons = [`redundancy:${e.path[e.path.length - 1]}`];
    }
    const metrics = prev.metrics ? { ...prev.metrics } : null;
    if (n.kind === "station" && metrics) {
      const x = soh.get(n.station);
      if (x) {
        metrics.battery_v = x.battery_v ?? metrics.battery_v;
        metrics.temperature_c = x.temperature_c ?? metrics.temperature_c;
        const vals = Object.values(x.mass_position_pct);
        if (vals.length) metrics.mass_max_pct = Math.max(...vals.map(Math.abs));
      }
      const lat = s.qc?.streams.filter((q) => stationOfSid(q.sid) === n.station && typeof q.latency_p95 === "number").map((q) => q.latency_p95!) ?? [];
      if (lat.length) metrics.latency_s = Math.max(...lat);
      if (condition === "down") metrics.completeness_pct = 0;
      const flags = [
        ...(own.get(n.id) ?? []),
        ...(x?.flags ?? []).filter((f) => f.severity !== "info").map((f) => (f.kind === "battery-low" && f.severity === "fault" ? "battery-fault" : f.kind)),
        ...(qcFlags.get(n.station) ?? []),
        ...(gps.get(n.station)?.locked === false ? ["gps-unlocked"] : []),
        ...(s.devices.find((d) => d.station_id === n.station)?.status === "offline" ? ["agent-offline"] : []),
      ];
      if (condition !== "down" && flags.length) {
        condition = "degraded";
        reasons = [...reasons, ...new Set(flags)];
      }
      if (condition === "degraded" && metrics.completeness_pct === 100) metrics.completeness_pct = 99;
    }
    if (n.kind === "link" && metrics) {
      const p = probes.get(n.id);
      if (p) {
        metrics.rtt_ms = p.up ? p.rtt_ms : null;
        metrics.loss_pct = p.loss === null ? metrics.loss_pct : Math.round(p.loss * 1000) / 10;
        if (condition === "ok" && (p.loss ?? 0) >= 0.2) {
          condition = "degraded";
          reasons = ["link-loss"];
        }
      }
    }
    if (n.kind === "host" && condition === "ok" && prev.condition === "degraded") {
      condition = "degraded";
      reasons = prev.reasons;
    }
    out.set(n.id, { ...prev, condition, reasons, metrics });
  }
  return out;
}

/**
 * The state at a time: the day's keyframe and the hourly changes after it, as the twin service stores them. A time in
 * the last few minutes is the live state.
 */
export function snapshotAt(w: World, at: number): Snapshot {
  if (at >= w.now - 5 * 60_000) return { at: new Date(w.now).toISOString(), live: true, nodes: [...w.live.values()] };
  const h = w.history;
  const i = hourIndex(h, at);
  const k = i - (i % 24);
  const keyframe: Snapshot = { at: new Date(hourTime(h, k)).toISOString(), live: false, nodes: w.graph.nodes.map((n) => stateAtHour(w, n.id, k)) };
  const changes: StateChange[] = [];
  for (let j = k + 1; j <= i; j++) {
    const t = new Date(hourTime(h, j)).toISOString();
    for (const n of w.graph.nodes) {
      const s = stateAtHour(w, n.id, j);
      changes.push({ at: t, node_id: n.id, condition: s.condition, reasons: s.reasons, metrics: s.metrics ?? undefined });
    }
  }
  const state = stateAt([keyframe], changes, new Date(at).toISOString());
  for (const n of w.graph.nodes) {
    const s = state.get(n.id);
    if (s) {
      const full = stateAtHour(w, n.id, i);
      s.reported = full.reported;
      s.desired = full.desired;
    }
  }
  return { at: new Date(at).toISOString(), live: false, nodes: w.graph.nodes.map((n) => state.get(n.id)!).filter(Boolean) };
}

const RANK: Record<string, number> = { x: 3, d: 2, u: 1, p: 1, o: 0 };

/** Each node's condition per step, the worst of the hours in it; the last step ends with the live state. */
export function timeline(w: World, from: number, to: number, stepS: number): Timeline {
  const h = w.history;
  const step = stepS * 1000;
  const start = Math.max(h.start, Math.floor(from / step) * step);
  const end = Math.min(w.now, to);
  const times: string[] = [];
  for (let t = start; t <= end; t += step) times.push(new Date(t).toISOString());
  const nodes: Record<string, string> = {};
  for (const n of w.graph.nodes) {
    const row = h.conditions.get(n.id) ?? "";
    let s = "";
    times.forEach((iso, k) => {
      const t0 = Date.parse(iso);
      let worst = "o";
      for (let t = t0; t < t0 + step && t <= end; t += HOUR) {
        const c = row[hourIndex(h, t)] ?? "u";
        if (RANK[c]! > RANK[worst]!) worst = c;
      }
      if (k === times.length - 1 && end >= w.now - HOUR) {
        const live = CONDITION_CHAR[w.live.get(n.id)?.condition ?? "unknown"];
        if (RANK[live]! > RANK[worst]!) worst = live;
      }
      s += worst;
    });
    nodes[n.id] = s;
  }
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString(), step_s: stepS, times, nodes };
}

/** The station a node belongs to: its own, or the one station it alone serves (its telemetry link, its power). */
function stationOf(w: World, id: string): string {
  const n = w.graph.nodes.find((x) => x.id === id);
  if (!n) return "";
  if (n.station) return n.station;
  const served = w.graph.edges.filter((e) => e.to === id && (e.role === "telemetry" || e.role === "power")).map((e) => w.graph.nodes.find((x) => x.id === e.from));
  return served.length === 1 && served[0]?.kind === "station" ? served[0].station : "";
}

/** Every change between two times, from the twin's own history and the sources' records, newest first. */
export async function changes(w: World, from: number, to: number, node?: string): Promise<Change[]> {
  const h = w.history;
  const out: Change[] = [];
  const iso = (t: number) => new Date(t).toISOString();
  for (const n of w.graph.nodes) {
    const row = h.conditions.get(n.id) ?? "";
    for (let i = 1; i < row.length; i++) {
      if (row[i] === row[i - 1]) continue;
      const t = hourTime(h, i);
      if (t < from || t > to) continue;
      const why = h.reasons.get(n.id)?.[i] ?? h.reasons.get(n.id)?.[i - 1] ?? [];
      out.push({ id: `tw-${n.id}-${i}`, at: iso(t), node_id: n.id, station: stationOf(w, n.id), source: "twin", kind: "condition", summary: why.join(" "), from: CHAR[row[i - 1]!]!, to: CHAR[row[i]!]!, actor: "", ref: n.name });
    }
  }
  for (const d of h.device) {
    if (d.at < from || d.at > to) continue;
    out.push({ id: `dv-${d.station}-${d.at}`, at: iso(d.at), node_id: d.station, station: d.station, source: d.kind === "firmware" ? "fleet" : d.kind === "visit" ? "planner" : "device", kind: d.kind, summary: d.summary, from: d.from, to: d.to, actor: d.kind === "visit" ? "technician@example.org" : "", ref: "" });
  }
  const [reg, maint, incidents] = await Promise.all([loadRegistryChanges(iso(from)), loadMaintenance(), loadIncidents()]);
  const siteNode = new Map(w.graph.nodes.filter((n) => n.site_id).map((n) => [n.site_id, n.id]));
  const instrumentSite = new Map(w.sources.doc.instruments.map((i) => [i.id, i.site_id]));
  const assetSite = new Map(w.sources.doc.assets.map((a) => [a.id, a.site_id]));
  for (const e of reg) {
    const t = Date.parse(e.at);
    if (t < from || t > to) continue;
    const site = e.object_type === "site" ? e.object_id : e.object_type === "instrument" ? instrumentSite.get(e.object_id) : e.object_type === "asset" ? assetSite.get(e.object_id) || e.site_id || "" : e.site_id || "";
    const nodeId = e.object_type === "link" ? e.object_id : w.graph.nodes.some((n) => n.id === hostId(e.object_id)) ? hostId(e.object_id) : siteNode.get(site ?? "") ?? "";
    const kind = ["maintenance", "visit"].includes(e.kind) ? "visit" : e.kind === "note" ? "note" : ["asset", "instrument"].includes(e.object_type) ? "equipment" : "structure";
    out.push({ id: `rg-${e.id}`, at: e.at, node_id: nodeId, station: stationOf(w, nodeId), source: "registry", kind, summary: e.summary, from: "", to: e.kind, actor: e.actor, ref: e.object_name });
  }
  for (const s of maint) {
    const nodeId = s.station && w.graph.nodes.some((n) => n.id === s.station) ? s.station : siteNode.get(s.site_id) ?? "";
    for (const l of s.log) {
      const t = Date.parse(`${l.day}T09:00:00Z`);
      if (t < from || t > to) continue;
      out.push({ id: `pl-${l.id}`, at: iso(t), node_id: nodeId, station: stationOf(w, nodeId), source: "planner", kind: "visit", summary: s.title, from: "", to: l.notes, actor: l.by, ref: s.name });
    }
  }
  for (const inc of incidents) {
    const t = Date.parse(inc.opened_at);
    if (t < from || t > to) continue;
    const nodeId = inc.root.kind === "gateway" ? gatewayId(inc.root.id) : w.graph.nodes.some((n) => n.id === inc.root.id) ? inc.root.id : "";
    if (!w.graph.nodes.some((n) => n.id === nodeId)) continue;
    out.push({ id: `hl-${inc.key}-${t}`, at: inc.opened_at, node_id: nodeId, station: stationOf(w, nodeId), source: "health", kind: "incident", summary: inc.reason, from: inc.root.layer, to: inc.resolved_at ? "resolved" : "open", actor: inc.owner, ref: inc.key });
  }
  const wanted = node ? new Set([node, ...w.graph.edges.filter((e) => e.from === node).map((e) => e.to)]) : null;
  return out.filter((c) => !wanted || wanted.has(c.node_id) || (node && c.station === node)).sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

const UNIT: Record<Forecast["metric"], string> = { battery_v: "V", mass_position: "%", storage_pct: "%", loss_pct: "%" };

/** Trends of the conditions that wear out, each with when it crosses its limits. */
export function forecasts(w: World): Forecast[] {
  const h = w.history;
  const L = h.limits;
  const out: Forecast[] = [];
  const times = (series: number[]) => series.map((v, i) => ({ t: hourTime(h, i), v }));
  const make = (node: string, metric: Forecast["metric"], component: string, series: { t: number; v: number }[], warning: number, fault: number, direction: "falling" | "rising", method: string) => {
    const r = forecastSeries(series, { warning, fault, direction, now: w.now, horizonDays: 30 });
    if (!r) return;
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    out.push({
      id: `fc-${metric}-${node}${component ? `-${component}` : ""}`,
      node_id: node,
      station: stationOf(w, node),
      metric,
      component,
      unit: UNIT[metric],
      history: series.map((p) => ({ t: new Date(p.t).toISOString(), v: Math.round(p.v * 100) / 100 })),
      projection: r.projection.map((p) => ({ t: new Date(p.t).toISOString(), v: round2(p.v), lo: round2(p.lo), hi: round2(p.hi) })),
      slope_per_day: Math.round(r.fit.slope * DAY * 1000) / 1000,
      direction,
      warning,
      fault,
      crosses_warning_at: iso(r.crossesWarning),
      crosses_fault_at: iso(r.crossesFault),
      confidence: r.confidence,
      r2: Math.round(r.fit.r2 * 100) / 100,
      method,
    });
  };
  for (const [st, series] of h.battery) {
    const nights = daily(times(series), "min").slice(0, -1);
    make(st, "battery_v", "", nights, L.battery_warning_v, L.battery_fault_v, "falling", "linear trend of the nightly minimum");
  }
  for (const [st, comps] of h.mass) {
    const visit = [...h.device].reverse().find((d) => d.station === st && d.kind === "visit");
    const since = visit ? hourIndex(h, visit.at) + 1 : 0;
    const [component, series] = Object.entries(comps).sort((a, b) => Math.abs(b[1][HOURS - 1]!) - Math.abs(a[1][HOURS - 1]!))[0]!;
    const abs = times(series.map(Math.abs)).slice(since);
    make(st, "mass_position", component, daily(abs, "max"), L.mass_warning_pct, L.mass_fault_pct, "rising", visit ? "linear trend of the daily maximum since the last recentring" : "linear trend of the daily maximum");
  }
  for (const [id, series] of h.storage) make(id, "storage_pct", "", daily(times(series), "max"), L.storage_warning_pct, L.storage_fault_pct, "rising", "linear trend of the daily maximum");
  for (const [id, series] of h.loss) make(id, "loss_pct", "", daily(times(series), "max"), L.loss_warning_pct, L.loss_fault_pct, "rising", "linear trend of the daily maximum packet loss");
  return out;
}

const KIND: Record<Forecast["metric"], Prediction["kind"]> = { battery_v: "battery", mass_position: "mass_recentre", storage_pct: "storage", loss_pct: "link" };
const LEAD_DAYS: Record<Prediction["kind"], number> = { battery: 3, mass_recentre: 3, storage: 2, link: 3 };
export const PREDICTION_HORIZON_DAYS = 45;
export const MIN_CONFIDENCE = 0.25;

export type PredictionState = { dismissed: Record<string, { reason: string; by: string; at: string }>; tasks: Record<string, { task_id: string; task_name: string }> };

export function predictions(w: World, fc: Forecast[], st: PredictionState): Prediction[] {
  const out: Prediction[] = [];
  for (const f of fc) {
    const crossing = f.crosses_warning_at ?? f.crosses_fault_at;
    if (!crossing) continue;
    const at = Date.parse(crossing);
    if (at - w.now > PREDICTION_HORIZON_DAYS * DAY || f.confidence < MIN_CONFIDENCE) continue;
    const kind = KIND[f.metric];
    const id = `pr-${kind}-${f.node_id}`;
    const fault = f.crosses_fault_at && Date.parse(f.crosses_fault_at) - w.now <= 14 * DAY;
    const due = actBy(at, w.now, LEAD_DAYS[kind]);
    const task = st.tasks[id];
    const dismissed = st.dismissed[id];
    out.push({
      id,
      name: resourceName("twin_prediction", id) ?? "",
      forecast_id: f.id,
      node_id: f.node_id,
      station: f.station,
      kind,
      severity: fault ? "fault" : "warning",
      crosses_at: crossing,
      due: new Date(due).toISOString(),
      confidence: f.confidence,
      state: task ? "planned" : dismissed ? "dismissed" : "open",
      dismissed_reason: dismissed?.reason ?? "",
      dismissed_by: dismissed?.by ?? "",
      dismissed_at: dismissed?.at ?? "",
      task_id: task?.task_id ?? "",
      task_name: task?.task_name ?? "",
      suggested: suggestedTask(kind, due - w.now),
      created_at: new Date(Math.min(w.now, at - 20 * DAY)).toISOString(),
    });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

function suggestedTask(kind: Prediction["kind"], untilDue: number): Prediction["suggested"] {
  const priority = untilDue <= 3 * DAY ? "urgent" : untilDue <= 10 * DAY ? "high" : "normal";
  switch (kind) {
    case "battery":
      return { action: "replace_battery", kind: "maintenance", priority, estimate_hours: 6 };
    case "mass_recentre":
      return { action: "recentre_mass", kind: "maintenance", priority, estimate_hours: 3 };
    case "storage":
      return { action: "free_storage", kind: "maintenance", priority, estimate_hours: 2 };
    case "link":
      return { action: "inspect_link", kind: "inspection", priority, estimate_hours: 4 };
  }
}

/** Counts for the home page tiles, at a time. */
export function summary(w: World, at: number, preds: Prediction[], fc: Forecast[]): TwinSummary {
  const snap = snapshotAt(w, at);
  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  const count = (kind: string) => {
    const c = { ok: 0, degraded: 0, down: 0, unknown: 0, total: 0 };
    for (const n of w.graph.nodes.filter((x) => x.kind === kind)) {
      const s = byId.get(n.id)?.condition ?? "unknown";
      c.total++;
      if (s === "ok" || s === "degraded" || s === "down") c[s]++;
      else c.unknown++;
    }
    return c;
  };
  const in14 = fc.filter((f) => [f.crosses_warning_at, f.crosses_fault_at].some((x) => x && Date.parse(x) - w.now <= 14 * DAY)).length;
  return { at: snap.at, stations: count("station"), links: count("link"), gateways: count("gateway"), forecast_issues_14d: in14, open_predictions: preds.filter((p) => p.state === "open").length };
}

export const COVERAGE_RADIUS_KM = 10;

/** What fails, given the nodes already down at the time: stations, channels, coverage and recent events. */
export async function impact(w: World, failed: string[], at: number): Promise<Impact> {
  const snap = snapshotAt(w, at);
  const already = snap.nodes.filter((n) => n.condition === "down" && (n.reasons[0] ?? "").indexOf("upstream:") !== 0).map((n) => n.id);
  const before = propagate(w.graph, already);
  const after = propagate(w.graph, [...already, ...failed]);
  const stations = w.graph.nodes.filter((n) => n.kind === "station");
  const up = (fx: typeof before) => stations.filter((s) => fx.get(s.id)?.effect !== "down");
  const lost = stations.filter((s) => before.get(s.id)?.effect !== "down" && after.get(s.id)?.effect === "down");
  const degraded = stations.filter((s) => before.get(s.id)?.effect !== "degraded" && after.get(s.id)?.effect === "degraded");
  const pos = (list: typeof stations): LonLat[] => list.filter((s) => s.lon !== null && s.lat !== null).map((s) => ({ lon: s.lon!, lat: s.lat! }));
  const all = pos(stations);
  const grid = gridAround(all.length ? all : [{ lon: 0, lat: 0 }]);
  const cellsBefore = coverageCells(grid, pos(up(before)), COVERAGE_RADIUS_KM);
  const cellsAfter = coverageCells(grid, pos(up(after)), COVERAGE_RADIUS_KM);
  const areaBefore = areaByQuality(grid, cellsBefore);
  const areaAfter = areaByQuality(grid, cellsAfter);
  const lostSet = new Set(lost.map((s) => s.station));
  const coords = new Map(stations.filter((s) => s.lon !== null).map((s) => [s.station, { lon: s.lon!, lat: s.lat! }]));
  const evs = (await loadEvents(w.sources.doc.volcanoes[0]?.id ?? "")).map((e) => eventEffect(e, coords, lostSet));
  const affected = [...after.entries()]
    .filter(([id, e]) => {
      const b = before.get(id);
      return !(b && (b.effect === "down" || b.effect === e.effect));
    })
    .map(([id, e]) => ({ id, effect: e.effect, path: e.path }));
  return {
    at: snap.at,
    failed,
    affected,
    stations_lost: lost.map((s) => s.id),
    stations_degraded: degraded.map((s) => s.id),
    channels_lost: lost.flatMap((s) => s.channels),
    coverage: { grid, before: cellsBefore, after: cellsAfter, area_km2_before: areaBefore, area_km2_after: areaAfter, radius_km: COVERAGE_RADIUS_KM },
    events: evs.sort((a, b) => b.time.localeCompare(a.time)),
    summary: {
      stations_total: stations.length,
      stations_lost: lost.length,
      channels_total: up(before).flatMap((s) => s.channels).length,
      channels_lost: lost.flatMap((s) => s.channels).length,
      events_checked: evs.length,
      events_degraded: evs.filter((e) => e.lost_stations.length > 0).length,
      events_unlocatable: evs.filter((e) => e.locatable_before && !e.locatable_after).length,
      locatable_km2_before: Math.round((areaBefore.good + areaBefore.fair) * 10) / 10,
      locatable_km2_after: Math.round((areaAfter.good + areaAfter.fair) * 10) / 10,
    },
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;
