import { clsx } from "clsx";
import { useMemo } from "react";
import { AlertOctagon, AlertTriangle, ChevronsUp, Info, type LucideIcon } from "lucide-react";
import { useTeams } from "../api/client";
import type { Alarm, Severity, Subject } from "../api/schemas";
import { useAT, type AT } from "./frame";

/** Each priority's icon, colours and label key: never colour alone. */
export const SEV: Record<Severity, { icon: LucideIcon; text: string; soft: string; fill: string; stroke: string; key: "sevCritical" | "sevHigh" | "sevMedium" | "sevLow"; short: string }> = {
  critical: { icon: AlertOctagon, text: "text-bad", soft: "bg-bad-soft", fill: "var(--c-bad)", stroke: "var(--c-bad-strong)", key: "sevCritical", short: "P1" },
  high: { icon: ChevronsUp, text: "text-bad", soft: "bg-bad-soft", fill: "var(--c-bad-soft)", stroke: "var(--c-bad)", key: "sevHigh", short: "P2" },
  medium: { icon: AlertTriangle, text: "text-warn", soft: "bg-warn-soft", fill: "var(--c-warn-soft)", stroke: "var(--c-warn)", key: "sevMedium", short: "P3" },
  low: { icon: Info, text: "text-info", soft: "bg-info-soft", fill: "var(--c-info-soft)", stroke: "var(--c-info)", key: "sevLow", short: "P4" },
};

export const sevRank = (s: Severity) => 4 - ["critical", "high", "medium", "low"].indexOf(s);

export function SeverityBadge({ severity, compact }: { severity: Severity; compact?: boolean }) {
  const t = useAT();
  const s = SEV[severity];
  const Icon = s.icon;
  return (
    <span className={clsx("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-semibold", s.soft, s.text)}>
      <Icon aria-hidden className="size-3.5" />
      {compact ? s.short : `${s.short} ${t(s.key)}`}
      {compact && <span className="sr-only">{t(s.key)}</span>}
    </span>
  );
}

const STATE_TONE: Record<Alarm["state"], string> = {
  raised: "bg-bad-soft text-bad",
  acknowledged: "bg-warn-soft text-warn",
  resolved: "bg-ok-soft text-ok",
  cleared: "bg-surface-2 text-fg-muted",
};
const STATE_KEY = { raised: "stateRaised", acknowledged: "stateAcknowledged", resolved: "stateResolved", cleared: "stateCleared" } as const;

export function StateBadge({ alarm }: { alarm: Pick<Alarm, "state" | "shelved"> }) {
  const t = useAT();
  if (alarm.shelved) return <span className="inline-flex whitespace-nowrap rounded-md bg-info-soft px-1.5 py-0.5 text-xs font-medium text-info">{t("stateShelved")}</span>;
  return <span className={clsx("inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium", STATE_TONE[alarm.state])}>{t(STATE_KEY[alarm.state])}</span>;
}

export function DrillBadge() {
  const t = useAT();
  return <span className="inline-flex whitespace-nowrap rounded-md bg-info-soft px-1.5 py-0.5 text-xs font-semibold text-info">{t("drillBadge")}</span>;
}

const SOURCE_KEY: Record<string, "srcEvents" | "srcHealth" | "srcLahar" | "srcAviation" | "srcTwin" | "srcGas" | "srcSimilarity" | "srcThermal" | "srcInfrasound" | "srcCriteria" | "srcManual" | "srcSignal" | "srcDrill"> = {
  events: "srcEvents", health: "srcHealth", lahar: "srcLahar", aviation: "srcAviation", twin: "srcTwin", gas: "srcGas", similarity: "srcSimilarity", thermal: "srcThermal", infrasound: "srcInfrasound", criteria: "srcCriteria", manual: "srcManual", signal: "srcSignal", drill: "srcDrill",
};
export const sourceLabel = (t: AT, s: string) => (SOURCE_KEY[s] ? t(SOURCE_KEY[s]!) : s);

const KIND_KEY: Record<string, Parameters<AT>[0]> = {
  station: "kindStation", stream: "kindStream", post: "kindPost", gateway: "kindGateway", "acquisition-server": "kindAcquisition", service: "kindService",
  application: "kindApplication", "consumer-group": "kindConsumerGroup", river: "kindRiver", volcano: "kindVolcano", catalogue: "kindCatalogue", other: "kindOther",
};
export const kindLabel = (t: AT, k: string) => (KIND_KEY[k] ? t(KIND_KEY[k]!) : k);
export const subjectText = (t: AT, s: Subject) => (s.kind === "other" && !s.id ? t("kindOther") : `${kindLabel(t, s.kind)} ${s.label || s.id}`);

const TARGET_KEY = { primary: "targetPrimary", secondary: "targetSecondary", head: "targetHead" } as const;
export const targetLabel = (t: AT, x: string) => t(TARGET_KEY[x as keyof typeof TARGET_KEY] ?? "targetHead");

/** People by email, from the teams' member lists; anyone else is shown by the part of their email before the @. */
export function usePeople(): (email: string) => string {
  const teams = useTeams();
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const tm of teams.data ?? []) for (const m of tm.members) names.set(m.email, m.display_name);
    return (email: string) => names.get(email) ?? (email.includes("@") ? email.split("@")[0]! : email);
  }, [teams.data]);
}

const HUES = [210, 340, 150, 25, 275, 185, 0, 120, 250, 305, 195, 320];

/** A colour per person, spread over the hues in the order of everyone the teams name, so faces and shifts match everywhere. */
export function useHue(): (email: string) => number {
  const teams = useTeams();
  return useMemo(() => {
    const all = [...new Set((teams.data ?? []).flatMap((tm) => tm.members.map((m) => m.email)))].sort();
    return (email: string) => {
      const i = all.indexOf(email);
      if (i >= 0) return HUES[i % HUES.length]!;
      let h = 0;
      for (const c of email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      return HUES[h % HUES.length]!;
    };
  }, [teams.data]);
}
export const initials = (name: string) =>
  name
    .split(/[\s.@_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** A person as a coloured disc with initials, then the name unless only the face is wanted. */
export function Person({ email, name, size = "md", faceOnly, label }: { email: string; name: string; size?: "sm" | "md" | "lg"; faceOnly?: boolean; label?: string }) {
  const hue = useHue();
  if (!email) return null;
  const px = size === "lg" ? "size-11 text-sm" : size === "sm" ? "size-6 text-[0.75rem]" : "size-8 text-xs";
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span
        aria-hidden
        className={clsx("inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ring-2 ring-surface", px)}
        style={{ background: `hsl(${hue(email)} 55% 32%)` }}
      >
        {initials(name)}
      </span>
      {faceOnly ? <span className="sr-only">{label ? `${label}: ${name}` : name}</span> : <span className="min-w-0 truncate text-sm text-fg">{name}</span>}
    </span>
  );
}

/** "2 h 05 min", "35 s": a duration as people say it on duty. */
export function fmtDuration(t: AT, ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("durSeconds", { n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? t("durMinutes", { m, s: String(s % 60).padStart(2, "0") }) : t("durMinutesOnly", { m });
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? t("durHours", { h, m: String(m % 60).padStart(2, "0") }) : t("hoursShort", { n: h });
  return t("durDays", { d: Math.floor(h / 24), h: h % 24 });
}

export const hhmm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
export const dayHhmm = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
