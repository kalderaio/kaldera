/**
 * Link states from the gateways' probes. A link is up when any still-reporting gateway that probes it sees
 * the far end answer, down only when every such gateway fails, and unknown when only stopped gateways probe it.
 */
import type { GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, classify, type Freshness } from "@openkaldera/ui";

export type LinkProbe = {
  status: Extract<Freshness, "ok" | "stopped" | "unknown">;
  /** Best round-trip time among the gateways that see it up. */
  rttMs: number | null;
  /** Lowest loss (fraction 0 to 1) among the gateways that see it up; among all of them when it is down. */
  loss: number | null;
  /** Since when it has been in this state, from the gateway that reported it (earliest when several agree). */
  since: string | null;
  gateways: string[];
  /** The address the gateways probe, as they report it (their own configuration may set it, not the registry). */
  target: string | null;
};

export function linkProbes(reports: GatewayReport[], now: number): Map<string, LinkProbe> {
  type Seen = { gateway: string; fresh: boolean; up: boolean; rtt: number | null; loss: number | null; since: string | null; target: string };
  const seen = new Map<string, Seen[]>();
  for (const r of reports) {
    // The same rule as the Gateways app: offline, or a push older than 30 s, says nothing current.
    const fresh = r.online && classify("gatewayReport", ageSeconds(r.received_at, now)) !== "stopped";
    for (const l of r.status.links) {
      const list = seen.get(l.link_id) ?? [];
      list.push({ gateway: r.id, fresh, up: l.up, rtt: l.rtt_ms, loss: l.loss, since: l.since, target: l.target });
      seen.set(l.link_id, list);
    }
  }
  const out = new Map<string, LinkProbe>();
  for (const [id, list] of seen) {
    const fresh = list.filter((s) => s.fresh);
    const gateways = [...new Set(list.map((s) => s.gateway))].sort();
    const target = list.find((s) => s.target)?.target ?? null;
    if (fresh.length === 0) {
      out.set(id, { status: "unknown", rttMs: null, loss: null, since: null, gateways, target });
      continue;
    }
    const up = fresh.filter((s) => s.up);
    const basis = up.length > 0 ? up : fresh;
    out.set(id, {
      status: up.length > 0 ? "ok" : "stopped",
      rttMs: min(up.map((s) => s.rtt)),
      loss: min(basis.map((s) => s.loss)),
      since: basis.map((s) => s.since).filter((v): v is string => v !== null).sort()[0] ?? null,
      gateways,
      target,
    });
  }
  return out;
}

function min(vs: (number | null)[]): number | null {
  const ns = vs.filter((v): v is number => v !== null && Number.isFinite(v));
  return ns.length ? Math.min(...ns) : null;
}
