/** Service health: services by layer, their data-path dependencies, and this browser's probe latency. */
import type { Freshness } from "@openkaldera/ui";

export const GROUPS = [
  { key: "acquisition", services: ["device", "ingest"] },
  { key: "streams", services: ["projector", "wavearchive", "seedlink", "qc"] },
  { key: "data", services: ["dataapi", "fdsnws"] },
  { key: "platform", services: ["iam", "registry", "health"] },
] as const;
export type GroupKey = (typeof GROUPS)[number]["key"];

/** The group of a service id; services the console does not know yet go to the platform group. */
export function groupOf(id: string): GroupKey {
  return GROUPS.find((g) => (g.services as readonly string[]).includes(id))?.key ?? "platform";
}

/**
 * The data path, from the deployment (deploy/k8s/base): Ingest writes the event stream; Projector, the wave
 * archive, SeedLink and QC consume it; the Data API serves what Projector stores, FDSNWS what the archive stores.
 */
export const DATA_PATH = {
  columns: ["receive", "process", "serve"] as const,
  nodes: [
    { id: "device", column: 0 },
    { id: "ingest", column: 0 },
    { id: "projector", column: 1 },
    { id: "wavearchive", column: 1 },
    { id: "seedlink", column: 1 },
    { id: "qc", column: 1 },
    { id: "dataapi", column: 2 },
    { id: "fdsnws", column: 2 },
  ],
  links: [
    { from: "ingest", to: "projector" },
    { from: "ingest", to: "wavearchive" },
    { from: "ingest", to: "seedlink" },
    { from: "ingest", to: "qc" },
    { from: "projector", to: "dataapi" },
    { from: "wavearchive", to: "fdsnws" },
  ],
};

export type Probe = { loading: boolean; readiness: "ready" | "not_ready" | "restarting" | "not_answering" };

/**
 * A probe's state from /readyz: ready (ok); restarting while it drains in a rollout (late, not a fault); not
 * ready (a dependency is down) or not answering (stopped); not checked yet (unknown).
 */
export function probeState(p: Probe): Freshness {
  if (p.loading) return "unknown";
  return p.readiness === "ready" ? "ok" : p.readiness === "restarting" ? "late" : "stopped";
}

/**
 * A link's state on the data path: stopped when its source is down or not ready (nothing flows), unknown when
 * the target is (the data reaches it but goes no further), late while either end restarts, else ok.
 */
export function linkState(from: Freshness, to: Freshness): Freshness {
  if (from === "stopped") return "stopped";
  if (to === "stopped" || to === "unknown" || from === "unknown") return "unknown";
  if (from === "late" || to === "late") return "late";
  return "ok";
}

/** Services downstream of a failing one on the data path (what it takes down with it). */
export function downstream(id: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => {
    for (const l of DATA_PATH.links) if (l.from === x && !out.has(l.to)) {
      out.add(l.to);
      walk(l.to);
    }
  };
  walk(id);
  return [...out];
}

export type LatencySample = { at: number; ms: number | null };

/** One sample per probe time, over a window; a failed probe is a gap (null). */
export function appendLatency(history: LatencySample[], s: LatencySample, windowMs = 30 * 60_000): LatencySample[] {
  if (!s.at) return history;
  const last = history[history.length - 1];
  if (last && last.at === s.at) return history;
  return [...history, s].filter((x) => x.at >= s.at - windowMs);
}
