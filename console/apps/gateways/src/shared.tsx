import { useEffect, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";
import { categoryLabel, formatBytes, formatNumber, useT, type AppCategory } from "@openkaldera/app-sdk";
import type { GatewayReport } from "@openkaldera/sdk";
import { Pipeline, Sparkline, type Freshness } from "@openkaldera/ui";
import { gatewaysMessages } from "./messages";
import { appendPoll, rates, sawRestart, SCREAM, SEEDLINK, topology, type Poll } from "./model";

/** A source kind's product name; an unknown kind is shown as sent. */
export function sourceKindName(kind: string, t: (k: "screamNode" | "seedlinkNode") => string): string {
  return kind === SEEDLINK ? t("seedlinkNode") : kind === SCREAM ? t("screamNode") : kind;
}

export function layerName(layer: string): string {
  if (!layer) return "";
  try {
    return categoryLabel(layer as AppCategory);
  } catch {
    return layer;
  }
}

// ---- poll history: kept for the session (overview and detail share it), never sent anywhere ------------

const history = new Map<string, Poll[]>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Feeds each new report into the history and returns it; rates are computed from successive reports. */
export function usePollHistory(reports: GatewayReport[] | undefined): Map<string, Poll[]> {
  useEffect(() => {
    if (!reports) return;
    let changed = false;
    for (const r of reports) {
      const before = history.get(r.id) ?? [];
      const after = appendPoll(before, { at: Date.parse(r.received_at), counters: r.status.counters });
      if (after !== before) {
        history.set(r.id, after);
        changed = true;
      }
    }
    if (changed) {
      version++;
      for (const l of listeners) l();
    }
  }, [reports]);
  useSyncExternalStore(subscribe, () => version);
  return history;
}

/** The data servers → gateways → ingest diagram with localized labels. Gateway nodes open the gateway's page. */
export function GatewayTopology({ reports, now, label }: { reports: GatewayReport[]; now: number; label: string }) {
  const t = useT(gatewaysMessages);
  const navigate = useNavigate();
  const topo = topology(reports, now);
  const word = (s: Freshness) => t(s === "ok" ? "stateCollecting" : s === "late" ? "stateBuffering" : s === "stopped" ? "stateStopped" : "stateUnknown");
  return (
    <Pipeline
      label={label}
      columns={[t("colServers"), t("colGateways"), t("colPlatform")]}
      nodes={topo.nodes.map((n) => ({
        id: n.id,
        column: n.column,
        status: n.status,
        label: n.kind === "server" ? n.name || sourceKindName(n.sourceKind ?? "", t) : n.kind === "ingest" ? t("ingestNode") : n.name,
        sublabel:
          n.kind === "server"
            ? n.detail
            : n.kind === "ingest"
              ? t("ingestSub")
              : t("gatewaySub", { state: word(n.status), streams: reports.find((r) => r.id === n.gatewayId)?.status.streams.length ?? 0 }),
        onActivate: n.gatewayId ? () => navigate(`/gateways/${encodeURIComponent(n.gatewayId!)}`) : undefined,
      }))}
      links={topo.links.map((l) => ({
        from: l.from,
        to: l.to,
        status: l.status,
        label:
          l.note?.kind === "condition"
            ? t("linkReason", { reason: l.note.reason || t("sourceDisconnected"), layer: layerName(l.note.layer) })
            : l.note?.kind === "recovery"
              ? t("linkRecovery", { count: l.note.count })
              : l.note?.kind === "backlog"
                ? t("linkBacklog", { bytes: formatBytes(l.note.bytes) })
                : undefined,
      }))}
    />
  );
}

/** Uploads, upload failures and gaps per second for one gateway, from the session's polls. */
export function RateSparklines({ polls }: { polls: Poll[] }) {
  const t = useT(gatewaysMessages);
  const series = [
    { key: "records_uploaded", label: t("rateUploads"), tone: "accent" as const },
    { key: "upload_failures", label: t("rateFailures"), tone: "bad" as const },
    { key: "gaps_detected", label: t("rateGaps"), tone: "warn" as const },
  ];
  if (polls.length < 2) return <p className="text-sm text-fg-muted">{t("collecting")}</p>;
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)]">
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-3">
        {series.map((s) => {
          const values = rates(polls, s.key).map((r) => r.perSecond);
          const nonzero = values.some((v) => (v ?? 0) > 0);
          return (
            <div key={s.key} className="min-w-0">
              <p className="mb-1 flex items-baseline justify-between gap-2 text-xs text-fg-muted">
                <span>{s.label}</span>
                <span className="font-medium tabular-nums text-fg">{formatNumber([...values].reverse().find((x) => x !== null) ?? 0, { maximumFractionDigits: 1 })}</span>
              </p>
              <Sparkline values={values} label={s.label} width={220} tone={s.key === "records_uploaded" || nonzero ? s.tone : "muted"} />
            </div>
          );
        })}
      </div>
      {sawRestart(polls) && <p className="text-xs text-warn">{t("restarted")}</p>}
    </div>
  );
}
