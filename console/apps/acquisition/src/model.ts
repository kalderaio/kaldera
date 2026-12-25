import { edgeComputers, isLegacyMethod, type Acquisition, type LinkProbe, type NetworkDocument } from "@openkaldera/registry";
import type { FleetStation, GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, classify, type Freshness, type SummaryTone } from "@openkaldera/ui";

type Asset = NetworkDocument["assets"][number];

/** What the platform can see of the live side. A null source means it is not available to this viewer. */
export type Live = {
  stations: Map<string, FleetStation> | null;
  gateways: GatewayReport[] | null;
  probes: Map<string, LinkProbe>;
  now: number;
};

/** One state per acquisition, worst first. Legacy scripts have no live signal: never healthy. */
export type Health = "failing" | "degraded" | "unmonitored" | "unknown" | "planned" | "healthy";
export const HEALTH_ORDER: Health[] = ["failing", "degraded", "unmonitored", "unknown", "planned", "healthy"];
export const HEALTH_STATUS: Record<Health, Freshness> = { failing: "stopped", degraded: "late", unmonitored: "unknown", unknown: "unknown", planned: "unknown", healthy: "ok" };

export const isAgentMethod = (m: string) => m === "agent-driver" || m === "agent-program";
export const isRetired = (a: Pick<Acquisition, "state">) => a.state === "retired";
export const active = (acqs: Acquisition[]) => acqs.filter((a) => !isRetired(a));

/** "FDSN:XX_ST01_00_H_H_Z" → "ST01". */
export function sidStation(sid: string): string {
  return sid.replace(/^FDSN:/, "").split("_")[1] ?? "";
}

/** The gateway that reports as the station: by its id, or by the station's streams it carries. */
export function gatewayFor(code: string, reports: GatewayReport[]): GatewayReport | undefined {
  if (!code) return undefined;
  return reports.find((r) => r.id === code || r.status.gateway_id === code) ?? reports.find((r) => r.status.streams.some((s) => sidStation(s.sid) === code));
}

export const gatewayFresh = (g: GatewayReport, now: number) => g.online && classify("gatewayReport", ageSeconds(g.received_at, now)) !== "stopped";

/** The reader's own signal: the agent's heartbeat and components, or the gateway's push and conditions. */
export function sourceStatus(a: Acquisition, live: Live): Freshness {
  if (isLegacyMethod(a.method)) return "unknown";
  if (isAgentMethod(a.method)) {
    if (!live.stations) return "unknown";
    const st = live.stations.get(a.station_code);
    if (!st || st.status !== "online") return "stopped";
    return st.components.some((c) => !c.ok) ? "late" : "ok";
  }
  if (a.method === "gateway") {
    if (!live.gateways) return "unknown";
    const g = gatewayFor(a.station_code, live.gateways);
    if (!g || !gatewayFresh(g, live.now)) return "stopped";
    return g.status.conditions.some((c) => !c.status) ? "late" : "ok";
  }
  return "unknown";
}

export const linkStatus = (id: string, live: Live): Freshness => live.probes.get(id)?.status ?? "unknown";

export function healthOf(a: Acquisition, live: Live): Health {
  if (a.state === "planned") return "planned";
  if (isLegacyMethod(a.method)) return "unmonitored";
  const src = sourceStatus(a, live);
  if (src === "stopped" || a.link_ids.some((l) => linkStatus(l, live) === "stopped")) return "failing";
  if (src === "late") return "degraded";
  if (src === "unknown") return "unknown";
  return "healthy";
}

export type Chain = {
  instruments: { id: string; kind: string; model: string; siteId: string }[];
  links: { id: string; kind: string; from: string; to: string; status: Freshness; probed: boolean }[];
  instrumentStatus: Freshness;
  computerStatus: Freshness;
  destination: { output: string; detail: string; status: Freshness };
};

/** Instrument → links → computer → destination, each hop with its state. */
export function chainOf(doc: NetworkDocument, a: Acquisition, live: Live): Chain {
  const h = healthOf(a, live);
  const src = sourceStatus(a, live);
  const legacy = isLegacyMethod(a.method) || a.state === "planned";
  return {
    instruments: a.instrument_ids.map((id) => {
      const i = doc.instruments.find((x) => x.id === id);
      return { id, kind: i?.kind ?? id, model: i?.model ?? "", siteId: i?.site_id ?? "" };
    }),
    links: a.link_ids.map((id) => {
      const l = doc.links.find((x) => x.id === id);
      return { id, kind: l?.kind ?? "", from: l?.from_site_id ?? "", to: l?.to_site_id ?? "", status: linkStatus(id, live), probed: live.probes.has(id) };
    }),
    instrumentStatus: h === "failing" ? "stopped" : h === "degraded" ? "late" : h === "healthy" ? "ok" : "unknown",
    computerStatus: legacy ? "unknown" : src,
    destination: { output: a.output, detail: a.output_detail, status: legacy || a.output !== "platform" ? "unknown" : src },
  };
}

export type HealthCounts = Record<Health, number>;

export function countHealth(acqs: Acquisition[], live: Live): HealthCounts {
  const out = Object.fromEntries(HEALTH_ORDER.map((h) => [h, 0])) as HealthCounts;
  for (const a of active(acqs)) out[healthOf(a, live)]++;
  return out;
}

/** The headline: the worst state decides its colour; parts are listed worst first. */
export function verdictOf(counts: HealthCounts): { status: Freshness; total: number; parts: { health: Health; count: number }[] } {
  const total = HEALTH_ORDER.reduce((n, h) => n + counts[h], 0);
  const parts = HEALTH_ORDER.filter((h) => counts[h] > 0).map((health) => ({ health, count: counts[health] }));
  const status: Freshness = total === 0 ? "unknown" : counts.failing ? "stopped" : counts.degraded || counts.unmonitored ? "late" : counts.unknown || counts.planned ? "unknown" : "ok";
  return { status, total, parts };
}

/** Migration progress: how many acquisitions are in each state, managed first. */
export const STATE_BAR: { state: string; tone: SummaryTone }[] = [
  { state: "managed", tone: "ok" },
  { state: "migrating", tone: "info" },
  { state: "legacy", tone: "warn" },
  { state: "planned", tone: "muted" },
];
export function stateCounts(acqs: Acquisition[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(STATE_BAR.map((s) => [s.state, 0]));
  for (const a of active(acqs)) if (a.state in out) out[a.state]!++;
  return out;
}

export type ComputerGroup = { hostId: string; asset: Asset | null; acquisitions: Acquisition[]; stations: string[] };

/** Acquisitions in use grouped by the computer that runs them, worst first, then by asset tag. */
export function byComputer(doc: NetworkDocument, acqs: Acquisition[], live: Live): ComputerGroup[] {
  const groups = new Map<string, Acquisition[]>();
  for (const a of active(acqs)) groups.set(a.host_asset_id, [...(groups.get(a.host_asset_id) ?? []), a]);
  const rank = (a: Acquisition) => HEALTH_ORDER.indexOf(healthOf(a, live));
  return [...groups]
    .map(([hostId, list]) => ({
      hostId,
      asset: doc.assets.find((x) => x.id === hostId) ?? null,
      acquisitions: [...list].sort((x, y) => rank(x) - rank(y) || x.display_name.localeCompare(y.display_name)),
      stations: [...new Set(list.filter((a) => isAgentMethod(a.method) && a.station_code).map((a) => a.station_code))].sort(),
    }))
    .sort((x, y) => rank(x.acquisitions[0]!) - rank(y.acquisitions[0]!) || (x.asset?.asset_tag ?? x.hostId).localeCompare(y.asset?.asset_tag ?? y.hostId));
}

/** The agent runs on Linux today; a Windows computer waits for agent support. */
export const agentSupportPending = (asset: Pick<Asset, "os"> | null) => asset?.os === "windows";

export type Gaps = {
  instruments: NetworkDocument["instruments"];
  computers: Asset[];
  toMigrate: Acquisition[];
};

/** What is not yet accounted for: instruments nobody reads, idle computers, and scripts writing outside the platform. */
export function gapsOf(doc: NetworkDocument, acqs: Acquisition[]): Gaps {
  const inUse = active(acqs);
  const read = new Set(inUse.flatMap((a) => a.instrument_ids));
  const hosts = new Set(inUse.map((a) => a.host_asset_id));
  return {
    instruments: doc.instruments.filter((i) => !read.has(i.id)),
    computers: edgeComputers(doc).filter((c) => !hosts.has(c.id)),
    toMigrate: inUse.filter((a) => a.output !== "platform").sort((x, y) => x.display_name.localeCompare(y.display_name)),
  };
}
