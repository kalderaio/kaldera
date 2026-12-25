import { format } from "@openkaldera/app-sdk";
import { ageSeconds, shortDuration } from "@openkaldera/ui";
import type { LinkProbe } from "./linkProbes";
import { networkMessages } from "./messages";

/** "Up · 14 ms · 0% loss · for 3 min", "Down · for 12 min", "No current probe"; undefined when not probed. */
export function probeText(p: LinkProbe | undefined, now: number): string | undefined {
  if (!p) return undefined;
  const m = networkMessages;
  if (p.status === "unknown") return format(m, "linkUnknown");
  const parts = [format(m, p.status === "ok" ? "linkUp" : "linkDown")];
  if (p.status === "ok" && p.rttMs !== null) parts.push(format(m, "linkRtt", { ms: p.rttMs < 10 ? Math.round(p.rttMs * 10) / 10 : Math.round(p.rttMs) }));
  if (p.loss !== null && p.loss > 0 && p.loss < 1) parts.push(format(m, "linkLoss", { pct: Math.round(p.loss * 100) }));
  if (p.since) parts.push(format(m, "linkFor", { time: shortDuration(ageSeconds(p.since, now) ?? 0) }));
  return parts.join(" · ");
}

/** Dot colour for a link's probe state; neutral when not probed. */
export function probeDot(p: LinkProbe | undefined): string {
  return p?.status === "ok" ? "bg-ok" : p?.status === "stopped" ? "bg-bad" : "bg-fg-subtle";
}
