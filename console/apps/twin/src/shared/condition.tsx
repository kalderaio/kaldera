import { clsx } from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { FRESHNESS_COLOR, StatusBadge, StatusGlyph, type Freshness } from "@openkaldera/ui";
import type { Condition, NodeKind, TwinNode } from "../api/schemas";
import { twinMessages } from "../messages";

export const useTT = () => useT(twinMessages);
export type TT = ReturnType<typeof useTT>;

/** A condition drawn with the console's state visuals: ok, degraded as late, down as stopped. */
export const FRESH: Record<Condition, Freshness> = { ok: "ok", degraded: "late", down: "stopped", unknown: "unknown", planned: "unknown" };
export const conditionColor = (c: Condition) => FRESHNESS_COLOR[FRESH[c]];

const CONDITION_KEY = { ok: "condOk", degraded: "condDegraded", down: "condDown", unknown: "condUnknown", planned: "condPlanned" } as const;
export const conditionText = (t: TT, c: Condition) => t(CONDITION_KEY[c]);

export function ConditionBadge({ condition, className }: { condition: Condition; className?: string }) {
  const t = useTT();
  return <StatusBadge status={FRESH[condition]} className={className}>{conditionText(t, condition)}</StatusBadge>;
}

export function ConditionGlyph({ condition, size, className }: { condition: Condition; size?: number; className?: string }) {
  return <StatusGlyph status={FRESH[condition]} size={size} className={className} />;
}

const KIND_KEY: Record<NodeKind, "kindStation" | "kindPost" | "kindOffice" | "kindRepeater" | "kindLink" | "kindGateway" | "kindPower" | "kindHost" | "kindPlatform"> = {
  station: "kindStation", post: "kindPost", office: "kindOffice", repeater: "kindRepeater", link: "kindLink", gateway: "kindGateway", power: "kindPower", host: "kindHost", platform: "kindPlatform",
};
export const kindText = (t: TT, k: NodeKind) => t(KIND_KEY[k]);

/** A node's name for people: "Power · ST03" for a supply, "Link st03 (radio)" for a link. */
export function nodeLabel(t: TT, n: TwinNode | undefined, id = ""): string {
  if (!n) return id;
  if (n.kind === "power") return t("powerOf", { place: n.label });
  if (n.kind === "link") return t("linkOf", { name: n.label, kind: n.link_kind || n.sub });
  if (n.kind === "platform") return t("platformLabel");
  return n.label;
}

const REASON_KEYS = {
  "link-down": "reasonLinkDown", "link-loss": "reasonLinkLoss", "power-out": "reasonPowerOut", "gateway-offline": "reasonGatewayOffline", "no-data": "reasonNoData", down: "reasonDown",
  "battery-low": "reasonBatteryLow", "battery-fault": "reasonBatteryFault", "mass-position": "reasonMassPosition", latency: "reasonLatency", drift: "reasonDrift", storage: "reasonStorage",
  "streams-stopped": "reasonStreamsStopped", "gps-unlocked": "reasonGpsUnlocked", "agent-offline": "reasonAgentOffline",
  upstream: "reasonUpstreamHidden", redundancy: "reasonRedundancyHidden", "not-recorded": "reasonNotRecorded",
} as const;

/** A reason code in words; upstream and redundancy codes name the node behind them. */
export function reasonText(t: TT, code: string, nameOf: (id: string) => string): string {
  const [head, arg] = code.split(/:(.*)/s) as [string, string | undefined];
  if (head === "upstream" && arg) return t("reasonUpstream", { node: nameOf(arg) });
  if (head === "redundancy" && arg) return t("reasonRedundancy", { node: nameOf(arg) });
  if (head === "qc" && arg) return t("reasonQc", { kind: arg });
  const key = REASON_KEYS[code as keyof typeof REASON_KEYS];
  return key ? t(key) : code;
}

/** A small coloured dot with the condition in its name, for dense lists. */
export function ConditionDot({ condition, label, className }: { condition: Condition; label?: string; className?: string }) {
  return <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={clsx("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: conditionColor(condition) }} />;
}
