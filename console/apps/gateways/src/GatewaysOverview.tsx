import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatBytes, formatNumber, useT } from "@openkaldera/app-sdk";
import { useGateways, type GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, ageText, Container, EmptyState, ErrorState, type Freshness, ListFilter, Loading, PageHeader, Pager, shortDuration, StatusBadge, StatusGlyph, StatusLegend, StatusMatrix, Table, Td, textMatches, Th, useNow, usePaged, Verdict } from "@openkaldera/ui";
import { gatewaysMessages } from "./messages";
import { coverage, gatewayState, pendingRecovery, problems, verdict, type Coverage, type Poll } from "./model";
import { GatewayTopology, layerName, RateSparklines, usePollHistory } from "./shared";


export function GatewaysOverview() {
  const t = useT(gatewaysMessages);
  const gateways = useGateways();
  const polls = usePollHistory(gateways.data);
  const now = useNow();
  if (gateways.isPending) return <Loading label={t("loadingAll")} />;
  if (gateways.isError) return <ErrorState error={gateways.error} onRetry={() => gateways.refetch()} />;
  const reports = gateways.data;
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      {reports.length === 0 ? (
        <EmptyState headingLevel={2} title={t("noGateways")} description={t("noGatewaysBody")} />
      ) : (
        <OverviewBody reports={reports} now={Math.max(now, Date.now())} polls={polls} />
      )}
    </>
  );
}

function OverviewBody({ reports, now, polls }: { reports: GatewayReport[]; now: number; polls: Map<string, Poll[]> }) {
  const t = useT(gatewaysMessages);
  const v = verdict(reports, now);
  const probs = problems(reports, now);
  const cov = useMemo(() => coverage(reports, now), [reports, now]);
  const [query, setQuery] = useState("");
  const { rows: shown, pager } = usePaged(reports.filter((r) => textMatches(query, r.id)), query);
  const headline =
    v.status === "ok"
      ? t("verdictOk", { total: v.total })
      : v.online === 0
        ? t("verdictNone")
        : t("verdict", { online: v.online, total: v.total, reading: v.readingFrom, backlog: v.backlogBytes > 0 ? t("backlogWaiting", { bytes: formatBytes(v.backlogBytes) }) : t("noBacklog") });

  return (
    <>
      <Verdict status={v.status} detail={t("verdictDetail", { count: v.problems })}>
        {headline}
      </Verdict>

      <Container title={t("topology")} description={t("topologyDescription")}>
        <GatewayTopology reports={reports} now={now} label={t("topology")} />
      </Container>

      <section aria-labelledby="gw-problems" className="mt-[var(--d-gap-l)]">
        <h2 id="gw-problems" className="type-heading mb-2 text-fg">
          {t("problems")}
        </h2>
        {probs.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <StatusGlyph status="ok" />
            {t("allHealthy")}
          </p>
        ) : (
          <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto rounded-xl border border-bad/40 bg-bad-soft p-[min(1rem,var(--d-pad))]">
            {probs.map((p) => (
              <li key={`${p.gatewayId}-${p.type}`} className="flex flex-wrap items-baseline gap-x-[var(--d-gap-s)] gap-y-0.5 text-sm">
                <StatusGlyph status="stopped" className="self-center" />
                <Link to={`/gateways/${encodeURIComponent(p.gatewayId)}?tab=conditions`} className="font-medium text-fg underline-offset-2 hover:underline">
                  {p.type === "Report" ? t("problemNotReporting", { gateway: p.gatewayId }) : t("problemLine", { gateway: p.gatewayId, type: p.type, reason: p.reason || p.type })}
                </Link>
                <span className="text-fg-muted">{t("layerCause", { layer: layerName(p.layer), cause: p.cause || "—" })}</span>
                <span className="text-fg-muted" title={p.since}>
                  {t("since", { time: shortDuration(ageSeconds(p.since, now) ?? 0) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("coverage")} description={t("coverageDescription")}>
          <CoverageMatrix cov={cov} now={now} />
        </Container>
      </div>

      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("rates")} description={t("ratesDescription")}>
          <div role="group" tabIndex={0} aria-label={t("rates")} className="flex max-h-[70dvh] flex-col gap-[var(--d-gap-l)] overflow-y-auto">
            {reports.map((r) => (
              <section key={r.id} aria-labelledby={`rates-${r.id}`}>
                <h3 id={`rates-${r.id}`} className="type-subheading mb-2 font-mono text-fg">
                  {r.id}
                </h3>
                <RateSparklines polls={polls.get(r.id) ?? []} />
              </section>
            ))}
          </div>
        </Container>
      </div>

      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("list")} actions={<ListFilter count={reports.length} value={query} onChange={setQuery} />} flush>
          <Table label={t("list")}>
            <thead>
              <tr>
                <Th>{t("gateway")}</Th>
                <Th>{t("state")}</Th>
                <Th>{t("lastReport")}</Th>
                <Th align="right">{t("streams")}</Th>
                <Th align="right">{t("backlog")}</Th>
                <Th>{t("colSourcesConnected")}</Th>
                <Th align="right">{t("pendingRecovery")}</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const s = gatewayState(r, now);
                return (
                  <tr key={r.id}>
                    <Td>
                      <Link to={`/gateways/${encodeURIComponent(r.id)}`} className="font-mono font-medium text-link hover:underline">
                        {r.id}
                      </Link>
                    </Td>
                    <Td>
                      <StatusBadge status={s} />
                    </Td>
                    <Td>
                      <span title={r.received_at}>{t("reportAge", { time: shortDuration(ageSeconds(r.received_at, now) ?? 0) })}</span>
                    </Td>
                    <Td align="right">{formatNumber(r.status.streams.length)}</Td>
                    <Td align="right">{formatBytes(r.status.buffer_pending_bytes)}</Td>
                    <Td>
                      <span title={r.status.sources.map((x) => `${x.id} ${x.addr}`).join(", ")}>
                        {t("sourcesConnected", { connected: r.status.sources.filter((x) => x.connected).length, total: r.status.sources.length })}
                      </span>
                    </Td>
                    <Td align="right">{formatNumber(pendingRecovery(r))}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {reports.length > 25 && <Pager {...pager} noun={t("gatewaysNoun")} />}
        </Container>
      </div>
    </>
  );
}

const STATE_KEY: Record<Freshness, "legendOk" | "legendLate" | "legendStopped" | "legendMissing"> = { ok: "legendOk", late: "legendLate", stopped: "legendStopped", unknown: "legendMissing" };

function CoverageMatrix({ cov, now }: { cov: Coverage; now: number }) {
  const t = useT(gatewaysMessages);
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)]">
      <div className="flex flex-wrap items-center justify-between gap-[var(--d-gap-s)]">
        <StatusLegend
          label={t("coverage")}
          items={(["ok", "late", "stopped", "unknown"] as Freshness[]).map((s) => ({ status: s, text: t(STATE_KEY[s]) }))}
        />
        <span className="text-xs text-fg-muted">{t("legendOrder", { order: cov.gateways.join(" | ") })}</span>
      </div>
      <StatusMatrix
        label={t("coverage")}
        rowHeader={t("stations")}
        rows={cov.rows.map((r) => ({ key: r.key, label: r.station, sublabel: r.network }))}
        columns={cov.columns.map((c) => ({ key: c, label: c }))}
        emptyLabel={(row, column) => t("cellEmpty", { row, column })}
        cell={(row, col) => {
          const c = cov.cells.get(`${row}|${col}`);
          if (!c) return null;
          const words = c.parts.map((p) => (p.stream ? t("cellPart", { gateway: p.gatewayId, state: t(STATE_KEY[p.status]).toLowerCase() }) : t("cellMissing", { gateway: p.gatewayId }))).join(", ");
          const detail = c.parts
            .map((p) =>
              p.stream
                ? t("cellDetailPart", {
                    gateway: p.gatewayId,
                    age: ageText(Math.max(0, p.stream.latency_seconds), p.status === "unknown" ? "ok" : p.status),
                    arrival: shortDuration(ageSeconds(p.stream.last_arrival, now) ?? 0),
                  })
                : t("cellDetailMissing", { gateway: p.gatewayId }),
            )
            .join(" · ");
          return {
            parts: c.parts.map((p) => ({ key: p.gatewayId, status: p.status })),
            label: t("cellLabel", { code: c.code, parts: words }),
            detail: t("cellDetail", { sid: c.sid, parts: detail }),
            flagged: c.missingOn.length > 0,
            onActivate: () => navigate(`/live?ch=${encodeURIComponent(c.code)}`),
          };
        }}
      />
      {cov.perGateway.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
          <span>{t("ownStreams")}</span>
          {cov.perGateway.map((p) => (
            <span key={p.sid} className="inline-flex items-center gap-1.5" title={p.sid}>
              <StatusGlyph status={p.status} />
              {t("ownStream", { gateway: p.gatewayId, age: t("reportAge", { time: shortDuration(ageSeconds(p.arrival, now) ?? 0) }) })}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
