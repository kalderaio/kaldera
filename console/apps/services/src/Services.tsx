import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { RefreshCw } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions, useServiceHealth } from "@openkaldera/sdk";
import { Button, Container, PageHeader, Pipeline, Sparkline, StatusBadge, StatusGlyph, Table, Td, Th, Verdict } from "@openkaldera/ui";
import { servicesMessages } from "./messages";
import { appendLatency, DATA_PATH, downstream, GROUPS, linkState, probeState, type GroupKey, type LatencySample } from "./model";

type Health = ReturnType<typeof useServiceHealth>[number];
const GROUP_KEY: Record<GroupKey, "groupAcquisition" | "groupStreams" | "groupData" | "groupPlatform"> = {
  acquisition: "groupAcquisition",
  streams: "groupStreams",
  data: "groupData",
  platform: "groupPlatform",
};
const COLUMN_KEY = { receive: "columnReceive", process: "columnProcess", serve: "columnServe" } as const;

// Latency per service while the page is open: this browser's probes, every 10 seconds.
const history = new Map<string, LatencySample[]>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function useLatencyHistory(health: Health[]): Map<string, LatencySample[]> {
  const key = health.map((h) => `${h.service.id}:${h.checkedAt}`).join(",");
  useEffect(() => {
    let changed = false;
    for (const h of health) {
      const before = history.get(h.service.id) ?? [];
      const after = appendLatency(before, { at: h.checkedAt, ms: h.ok ? h.latencyMs : null });
      if (after !== before) {
        history.set(h.service.id, after);
        changed = true;
      }
    }
    if (changed) {
      version++;
      for (const l of listeners) l();
    }
    // `key` changes exactly when a probe result does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useSyncExternalStore(subscribe, () => version);
  return history;
}

/** Service health: verdict → service tiles by layer with latency trends → data path → list. */
export function Services() {
  const t = useT(servicesMessages);
  const health = useServiceHealth();
  const qc = useQueryClient();
  const latency = useLatencyHistory(health);
  const canReadLogs = usePlatformPermissions(["logs.lines.read"]).can("logs.lines.read");
  const byId = new Map(health.map((h) => [h.service.id, h]));
  const failing = health.filter((h) => probeState(h) === "stopped");
  const restarting = health.filter((h) => probeState(h) === "late");
  const checking = health.some((h) => h.loading);
  const status = failing.length > 0 ? "stopped" : restarting.length > 0 ? "late" : checking ? "unknown" : "ok";
  const affected = [...new Set(failing.flatMap((h) => downstream(h.service.id)))].filter((id) => !failing.some((f) => f.service.id === id));
  const headline =
    status === "stopped"
      ? t("verdictDown", { count: failing.length, names: failing.map((h) => h.service.name()).join(", ") })
      : status === "late"
        ? t("verdictRestarting", { count: restarting.length, names: restarting.map((h) => h.service.name()).join(", ") })
        : status === "unknown" ? t("verdictChecking") : t("verdictOk", { total: health.length });
  const detail =
    status === "stopped" && affected.length > 0
      ? t("verdictAffected", { names: affected.map((id) => byId.get(id)?.service.name() ?? id).join(", ") })
      : t("latencyIsMeasuredFrom");

  return (
    <>
      <PageHeader
        title={t("services")}
        description={t("healthOfEveryPlatform")}
        actions={
          <Button onClick={() => qc.invalidateQueries({ queryKey: ["health"] })}>
            <RefreshCw aria-hidden className="size-4" />
            {t("checkNow")}
          </Button>
        }
      />
      <Verdict status={status} detail={detail}>
        {headline}
      </Verdict>

      <div className="gap-[var(--d-gap-l)] xl:columns-2 [&>*:not(:last-child)]:mb-[var(--d-gap-l)] [&>*]:break-inside-avoid">
        {GROUPS.map((g) => (
          <Container key={g.key} title={t(GROUP_KEY[g.key])}>
            <ul className="grid gap-[var(--d-gap-s)] sm:grid-cols-2">
              {g.services.map((id) => {
                const h = byId.get(id);
                return h ? (
                  <li key={id}>
                    <ServiceTile h={h} samples={latency.get(id) ?? []} />
                  </li>
                ) : null;
              })}
            </ul>
          </Container>
        ))}
      </div>

      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("pathTitle")} description={t("pathDescription")}>
          <Pipeline
            label={t("pathTitle")}
            columns={DATA_PATH.columns.map((c) => t(COLUMN_KEY[c]))}
            nodes={DATA_PATH.nodes.map((n) => {
              const h = byId.get(n.id);
              const st = h ? probeState(h) : "unknown";
              return {
                id: n.id,
                column: n.column,
                label: h?.service.name() ?? n.id,
                // Short enough for a node: the full wording is in the tiles and the list.
                sublabel: h ? stateWord(t, h) : "",
                status: st,
              };
            })}
            links={DATA_PATH.links.map((l) => {
              const a = byId.get(l.from);
              const b = byId.get(l.to);
              return { from: l.from, to: l.to, status: linkState(a ? probeState(a) : "unknown", b ? probeState(b) : "unknown") };
            })}
          />
        </Container>
      </div>

      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("platformServices")} flush>
          <Table label={t("platformServices")}>
            <thead>
              <tr>
                <Th>{t("service")}</Th>
                <Th>{t("role")}</Th>
                <Th>{t("endpoint")}</Th>
                <Th>{t("status")}</Th>
                <Th align="right">{t("latency")}</Th>
                {canReadLogs && <Th align="right">{t("logs")}</Th>}
              </tr>
            </thead>
            <tbody>
              {health.map((h) => (
                <tr key={h.service.id}>
                  <Td className="font-medium">{h.service.name()}</Td>
                  <Td className="text-fg-muted">{h.service.role()}</Td>
                  <Td mono className="text-fg-muted">
                    {h.service.prefix}
                  </Td>
                  <Td>
                    <span title={stateDetail(h)}>
                      <StatusBadge status={probeState(h)}>{stateWord(t, h)}</StatusBadge>
                    </span>
                  </Td>
                  <Td align="right" className="tabular-nums text-fg-muted">
                    {h.latencyMs === null ? "—" : t("ms", { latencyMs: h.latencyMs })}
                  </Td>
                  {canReadLogs && (
                    <Td align="right">
                      <Link to={`/logs?service=${encodeURIComponent(h.service.id)}`} aria-label={t("logsOf", { service: h.service.name() })} className="text-link hover:underline">
                        {t("logs")}
                      </Link>
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        </Container>
      </div>
    </>
  );
}

type T = (key: keyof (typeof servicesMessages)["en"], values?: Record<string, string | number>) => string;

function stateWord(t: T, h: Health): string {
  if (h.loading) return t("checking");
  switch (h.readiness) {
    case "ready":
      return t("ready");
    case "restarting":
      return t("restarting");
    case "not_answering":
      return t("notAnswering");
    default:
      return h.checks.length > 0 ? t("notReadyChecks", { checks: h.checks.map((c) => c.name).join(", ") }) : typeof h.error === "number" ? t("notReadyHttp", { status: h.error }) : t("notReady");
  }
}

/** The technical detail behind a state, for the tooltip: each failing check's error text. */
function stateDetail(h: Health): string | undefined {
  return h.checks.length > 0 ? h.checks.map((c) => (c.error ? `${c.name}: ${c.error}` : c.name)).join("\n") : undefined;
}

function ServiceTile({ h, samples }: { h: Health; samples: LatencySample[] }) {
  const t = useT(servicesMessages);
  const st = probeState(h);
  const values = samples.map((s) => s.ms);
  return (
    <article
      aria-labelledby={`svc-${h.service.id}`}
      className={`flex h-full flex-col gap-1.5 rounded-lg border-2 p-[min(0.75rem,var(--d-pad))] ${st === "stopped" ? "border-bad" : st === "unknown" ? "border-dashed border-line" : "border-line"}`}
    >
      <header className="flex items-center gap-2">
        <StatusGlyph status={st} />
        <h3 id={`svc-${h.service.id}`} className="font-semibold text-fg">
          {h.service.name()}
        </h3>
      </header>
      <p className={`text-xs ${st === "stopped" ? "font-medium text-bad" : st === "late" ? "text-warn" : "text-fg-muted"}`} title={stateDetail(h)}>
        {stateWord(t, h)}
      </p>
      {stateDetail(h) && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer text-link focus-visible:outline-2 focus-visible:outline-accent">{t("checkDetail")}</summary>
          <ul className="mt-1 break-words font-mono">
            {h.checks.map((c) => (
              <li key={c.name}>{c.error ? `${c.name}: ${c.error}` : c.name}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-fg-muted">{h.service.role()}</p>
      <div className="mt-auto flex items-end justify-between gap-[var(--d-gap-s)] pt-1">
        {values.filter((v) => v !== null).length > 1 ? (
          <Sparkline values={values} label={t("latencyTrend", { service: h.service.name() })} width={140} height={28} tone={st === "stopped" ? "bad" : "accent"} formatValue={(v) => t("ms", { latencyMs: Math.round(v) })} />
        ) : (
          <span className="text-xs text-fg-subtle">{t("collecting")}</span>
        )}
        <span className="text-sm font-semibold tabular-nums text-fg">{h.latencyMs === null || h.readiness === "not_answering" ? "—" : t("ms", { latencyMs: h.latencyMs })}</span>
      </div>
    </article>
  );
}
