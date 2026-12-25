/**
 * Preview history: thirty days of hourly state for every node of the real graph, shaped like the field. Batteries
 * charge by day and sag by night, one ageing; a radio link drops out now and then; a post loses mains for an
 * afternoon; a gateway goes offline while its twin carries on; a seismometer's mass drifts until it is recentred.
 * Conditions are derived through the same dependency propagation the impact analysis uses, so replay and "what if"
 * agree. The real twin service keeps this from the services' events instead.
 */
import type { Condition, TwinGraph } from "../api/schemas";
import { powerId } from "../model/graph";
import { propagate } from "../model/impact";

export const HOUR = 3_600_000;
export const DAY = 86_400_000;
export const HISTORY_DAYS = 30;
export const HOURS = HISTORY_DAYS * 24;

export type Limits = { battery_warning_v: number; battery_fault_v: number; mass_warning_pct: number; mass_fault_pct: number; storage_warning_pct: number; storage_fault_pct: number; latency_warning_s: number; loss_warning_pct: number; loss_fault_pct: number };
export const DEFAULT_LIMITS: Limits = { battery_warning_v: 12, battery_fault_v: 11.5, mass_warning_pct: 50, mass_fault_pct: 90, storage_warning_pct: 80, storage_fault_pct: 95, latency_warning_s: 15, loss_warning_pct: 5, loss_fault_pct: 20 };

/** A root failure: the node itself is down for a while, for a reason. */
export type Outage = { node: string; start: number; hours: number; reason: string };
export type DeviceEvent = { at: number; station: string; kind: "config" | "firmware" | "visit"; from: string; to: string; summary: string };

export type History = {
  /** The hour of the last step (now, floored). */
  end: number;
  start: number;
  outages: Outage[];
  device: DeviceEvent[];
  /** Per node, one character per hour (o, d, x). */
  conditions: Map<string, string>;
  /** Per node and hour, why it is not ok. */
  reasons: Map<string, (string[] | null)[]>;
  battery: Map<string, number[]>;
  temperature: Map<string, number[]>;
  mass: Map<string, Record<string, number[]>>;
  storage: Map<string, number[]>;
  latency: Map<string, number[]>;
  /** Packet loss per link and hour, percent. */
  loss: Map<string, number[]>;
  rtt: Map<string, number[]>;
  /** Config version and agent version per agent station and hour. */
  config: Map<string, { desired: number[]; reported: number[]; agent: string[] }>;
  limits: Limits;
};

/** Deterministic 0–1 from a string. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}
const jitter = (seed: string, i: number) => hash(`${seed}:${i}`) * 2 - 1;

export const hourIndex = (h: History, t: number) => Math.max(0, Math.min(HOURS - 1, Math.floor((t - h.start) / HOUR)));
export const hourTime = (h: History, i: number) => h.start + i * HOUR;

/** What each station is like, by position in the network, so any registry gets the same kinds of story. */
type Profile = { nightMinNow: number; declinePerDay: number; massDrift?: { component: string; recentredDaysAgo: number; slopePerDay: number; before: number }};
const PROFILES: Profile[] = [
  { nightMinNow: 12.44, declinePerDay: 0.001 },
  { nightMinNow: 12.47, declinePerDay: 0 },
  { nightMinNow: 12.15, declinePerDay: 0.017 },
  { nightMinNow: 12.42, declinePerDay: 0.002 },
  { nightMinNow: 12.5, declinePerDay: 0, massDrift: { component: "N", recentredDaysAgo: 12, slopePerDay: 0.62, before: 1.5 } },
  { nightMinNow: 12.32, declinePerDay: 0.007 },
];

export type Story = {
  stations: string[];
  flakyLink: string | null;
  busyPost: string | null;
  spareGateway: string | null;
  cellularUplink: string | null;
  crashStation: string | null;
  fillingHost: string | null;
  agentStations: string[];
};

/** Which real nodes play each part of the story. */
export function castStory(g: TwinGraph, agentStations: string[]): Story {
  const stations = g.nodes.filter((n) => n.kind === "station").map((n) => n.id).sort();
  const telemetry = (st: string) => g.edges.find((e) => e.from === st && e.role === "telemetry")?.to ?? null;
  const posts = g.nodes.filter((n) => n.kind === "post");
  const behind = (post: string) => g.edges.filter((e) => e.role === "relay" && e.to === post).length;
  const busy = [...posts].sort((a, b) => behind(b.id) - behind(a.id) || a.id.localeCompare(b.id))[0];
  const gateways = g.nodes.filter((n) => n.kind === "gateway").map((n) => n.id).sort();
  const cellular = g.nodes.find((n) => n.kind === "link" && n.link_kind === "cellular" && g.edges.some((e) => e.to === n.id && e.role === "uplink"));
  const host = g.nodes.find((n) => n.kind === "host" && n.site_id && g.nodes.some((p) => p.id === n.site_id && p.kind === "post")) ?? g.nodes.find((n) => n.kind === "host");
  return {
    stations,
    flakyLink: stations[3] ? telemetry(stations[3]) : null,
    busyPost: busy && behind(busy.id) > 0 ? busy.id : null,
    spareGateway: gateways.length > 1 ? gateways[gateways.length - 1]! : null,
    cellularUplink: cellular?.id ?? null,
    crashStation: stations[5] ?? null,
    fillingHost: host?.id ?? null,
    agentStations,
  };
}

export function outagesFor(story: Story, end: number): Outage[] {
  const ago = (days: number, hourOfDay = 0) => end - days * DAY + hourOfDay * HOUR;
  const out: Outage[] = [];
  if (story.flakyLink) {
    out.push({ node: story.flakyLink, start: ago(21, 3), hours: 4, reason: "link-down" });
    out.push({ node: story.flakyLink, start: ago(9, 14), hours: 6, reason: "link-down" });
    out.push({ node: story.flakyLink, start: ago(2, 5), hours: 3, reason: "link-down" });
  }
  if (story.busyPost) out.push({ node: powerId(story.busyPost), start: ago(14, 9), hours: 5, reason: "power-out" });
  if (story.spareGateway) out.push({ node: story.spareGateway, start: ago(6, 1), hours: 3, reason: "gateway-offline" });
  if (story.cellularUplink) out.push({ node: story.cellularUplink, start: ago(4, 20), hours: 2, reason: "link-down" });
  if (story.crashStation) out.push({ node: story.crashStation, start: ago(17, 22), hours: 8, reason: "no-data" });
  return out;
}

function profileOf(stations: string[], st: string): Profile {
  const i = stations.indexOf(st);
  return PROFILES[i >= 0 && i < PROFILES.length ? i : Math.floor(hash(st) * 2)]!;
}

/** Solar-charged 12 V battery: nightly minimum, rising to absorption by noon, sagging through the night. */
export function batteryAt(nightMin: number, localHour: number, sun: number): number {
  const lh = ((localHour % 24) + 24) % 24;
  if (lh >= 6 && lh < 18) return Math.min(14.2, nightMin + (0.5 * (lh - 6)) / 12 + sun * 1.05 * Math.sin((Math.PI * (lh - 6)) / 12));
  const k = ((lh - 18 + 24) % 24) / 12;
  return nightMin + 0.5 * (1 - k);
}

export function buildHistory(g: TwinGraph, opts: { now: number; agentStations?: string[]; agentVersions?: Record<string, string>; configVersions?: Record<string, number>; limits?: Partial<Limits> }): History {
  const end = Math.floor(opts.now / HOUR) * HOUR;
  const start = end - (HOURS - 1) * HOUR;
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const agentStations = opts.agentStations ?? [];
  const story = castStory(g, agentStations);
  const outages = outagesFor(story, end);
  const stations = story.stations;
  const node = new Map(g.nodes.map((n) => [n.id, n]));

  const battery = new Map<string, number[]>();
  const temperature = new Map<string, number[]>();
  const mass = new Map<string, Record<string, number[]>>();
  const latency = new Map<string, number[]>();
  for (const st of stations) {
    const p = profileOf(stations, st);
    const lonHours = (node.get(st)?.lon ?? 105) / 15;
    const b: number[] = [];
    const tc: number[] = [];
    const m: Record<string, number[]> = { Z: [], N: [], E: [] };
    const lat: number[] = [];
    const base = { Z: jitter(`${st}:mz`, 0) * 4, N: jitter(`${st}:mn`, 0) * 5, E: jitter(`${st}:me`, 0) * 3 };
    for (let i = 0; i < HOURS; i++) {
      const t = start + i * HOUR;
      const daysAgo = (end - t) / DAY;
      const localHour = new Date(t).getUTCHours() + lonHours;
      const sun = 0.55 + 0.45 * hash(`${st}:sun:${Math.floor(t / DAY)}`);
      const nightMin = p.nightMinNow + p.declinePerDay * daysAgo + jitter(`${st}:nm:${Math.floor(t / DAY)}`, 0) * 0.025;
      b.push(round2(batteryAt(nightMin, localHour, sun) + jitter(`${st}:b`, i) * 0.02));
      tc.push(round1(19 + 7 * Math.max(0, Math.sin((Math.PI * (((localHour % 24) + 24) % 24 - 7)) / 12)) + jitter(`${st}:t`, i) * 0.6));
      for (const c of ["Z", "N", "E"] as const) {
        let v = base[c] + jitter(`${st}:m${c}`, Math.floor(i / 6)) * 0.4;
        const d = p.massDrift;
        if (d && d.component === c) v = daysAgo > d.recentredDaysAgo ? d.before + 2.9 * (HISTORY_DAYS - daysAgo) : -3 + d.slopePerDay * (d.recentredDaysAgo - daysAgo);
        m[c]!.push(round1(v));
      }
      lat.push(round1(1.2 + Math.abs(jitter(`${st}:lat`, i)) * 0.8));
    }
    battery.set(st, b);
    temperature.set(st, tc);
    mass.set(st, m);
    latency.set(st, lat);
  }

  const storage = new Map<string, number[]>();
  const fill = (id: string, now: number, perDay: number) =>
    storage.set(id, Array.from({ length: HOURS }, (_, i) => round1(Math.min(100, now - perDay * ((end - (start + i * HOUR)) / DAY) + jitter(`${id}:s`, i) * 0.3))));
  if (story.fillingHost) fill(story.fillingHost, 72, 0.9);
  for (const st of agentStations) fill(st, 41, 0.3);

  // The flaky link's path is slowly closing in (vegetation, alignment): its loss creeps up between outages.
  const loss = new Map<string, number[]>();
  for (const l of g.nodes.filter((n) => n.kind === "link")) {
    const flaky = l.id === story.flakyLink;
    loss.set(l.id, Array.from({ length: HOURS }, (_, i) => {
      const daysAgo = (end - (start + i * HOUR)) / DAY;
      return round2(Math.max(0, flaky ? 0.2 + 0.115 * (HISTORY_DAYS - daysAgo) + jitter(`${l.id}:l`, i) * 0.35 : 0.15 + Math.abs(jitter(`${l.id}:l`, i)) * 0.3));
    }));
  }

  const rtt = new Map<string, number[]>();
  for (const l of g.nodes.filter((n) => n.kind === "link")) {
    const base = l.link_kind === "cellular" ? 85 : 18 + hash(l.id) * 40;
    const rising = l.id === story.flakyLink;
    rtt.set(l.id, Array.from({ length: HOURS }, (_, i) => round1(base * (rising ? 1 + i / HOURS : 1) + Math.abs(jitter(`${l.id}:r`, i)) * base * 0.25)));
  }

  // Agent stations: a configuration change every nine days or so, applied within the hour, and an agent upgrade.
  const config = new Map<string, { desired: number[]; reported: number[]; agent: string[] }>();
  const device: DeviceEvent[] = [];
  for (const st of agentStations) {
    const vNow = Math.max(1, opts.configVersions?.[st] ?? 3);
    const agentNow = opts.agentVersions?.[st] || "0.1.0";
    const agentBefore = previousVersion(agentNow);
    const steps = [10, 19, 27].slice(0, vNow - 1).map((d) => end - d * DAY + 11 * HOUR);
    const upgradeAt = end - 18 * DAY + 9 * HOUR;
    const desired: number[] = [];
    const reported: number[] = [];
    const agent: string[] = [];
    for (let i = 0; i < HOURS; i++) {
      const t = start + i * HOUR;
      const d = vNow - steps.filter((s) => s > t).length;
      desired.push(d);
      reported.push(steps.some((s) => s <= t && t - s < HOUR) ? d - 1 : d);
      agent.push(t >= upgradeAt ? agentNow : agentBefore);
    }
    config.set(st, { desired, reported, agent });
    steps.forEach((s, k) => device.push({ at: s, station: st, kind: "config", from: String(vNow - k - 1), to: String(vNow - k), summary: "config" }));
    if (upgradeAt > start) device.push({ at: upgradeAt + 40 * 60_000, station: st, kind: "firmware", from: agentBefore, to: agentNow, summary: "firmware" });
  }
  const recentred = stations.find((st) => profileOf(stations, st).massDrift);
  if (recentred) {
    const d = profileOf(stations, recentred).massDrift!;
    device.push({ at: end - d.recentredDaysAgo * DAY + 10 * HOUR, station: recentred, kind: "visit", from: "", to: d.component, summary: "recentre" });
  }

  // Conditions: root outages propagated over the graph, then each station's own condition on top.
  const conditions = new Map<string, string[]>(g.nodes.map((n) => [n.id, []]));
  const reasons = new Map<string, (string[] | null)[]>(g.nodes.map((n) => [n.id, []]));
  for (let i = 0; i < HOURS; i++) {
    const t = start + i * HOUR;
    const active = outages.filter((o) => t >= o.start && t < o.start + o.hours * HOUR);
    const fx = propagate(g, active.map((o) => o.node));
    for (const n of g.nodes) {
      let c: Condition = "ok";
      let why: string[] | null = null;
      const e = fx.get(n.id);
      if (e?.effect === "down") {
        c = "down";
        const root = active.find((o) => o.node === e.path[e.path.length - 1]);
        why = e.path.length === 1 ? [root?.reason ?? "down"] : [`upstream:${e.path[e.path.length - 1]}`];
      } else if (e?.effect === "degraded") {
        c = "degraded";
        why = [`redundancy:${e.path[e.path.length - 1]}`];
      }
      if (c !== "down" && n.kind === "station") {
        const own: string[] = [];
        const bv = battery.get(n.id)![i]!;
        if (bv < limits.battery_warning_v) own.push(bv < limits.battery_fault_v ? "battery-fault" : "battery-low");
        const mm = Math.max(...Object.values(mass.get(n.id)!).map((s) => Math.abs(s[i]!)));
        if (mm >= limits.mass_warning_pct) own.push("mass-position");
        if (latency.get(n.id)![i]! >= limits.latency_warning_s) own.push("latency");
        const cfg = config.get(n.id);
        if (cfg && cfg.desired[i] !== cfg.reported[i]) own.push("drift");
        if (own.length) {
          c = "degraded";
          why = [...(why ?? []), ...own];
        }
      }
      if (c === "ok" && n.kind === "link" && (loss.get(n.id)?.[i] ?? 0) >= limits.loss_warning_pct) {
        c = "degraded";
        why = ["link-loss"];
      }
      if (c !== "down" && n.kind === "host") {
        const s = storage.get(n.id)?.[i];
        if (s !== undefined && s >= limits.storage_warning_pct) {
          c = "degraded";
          why = ["storage"];
        }
      }
      conditions.get(n.id)!.push(c === "down" ? "x" : c === "degraded" ? "d" : "o");
      reasons.get(n.id)!.push(why);
    }
  }

  return {
    end,
    start,
    outages,
    device: device.filter((d) => d.at >= start && d.at <= end).sort((a, b) => a.at - b.at),
    conditions: new Map([...conditions].map(([k, v]) => [k, v.join("")])),
    reasons,
    battery,
    temperature,
    mass,
    storage,
    latency,
    loss,
    rtt,
    config,
    limits,
  };
}

function previousVersion(v: string): string {
  const parts = v.split(".").map((x) => Number.parseInt(x, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return v;
  const [a, b, c] = parts as [number, number, number];
  return c > 0 ? `${a}.${b}.${c - 1}` : b > 0 ? `${a}.${b - 1}.9` : v;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

