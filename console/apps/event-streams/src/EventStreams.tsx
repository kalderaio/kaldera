import { useQueryClient } from "@tanstack/react-query";
import { Activity, RefreshCw, Server, ShieldAlert, Users } from "lucide-react";
import { formatNumber } from "@openkaldera/i18n";
import { useEventStreams, type EventStreams as View } from "@openkaldera/sdk";
import { Button, Container, ErrorState, Loading, PageHeader, StatTile, Verdict, type Freshness } from "@openkaldera/ui";
import { ConsumersTable } from "./ConsumersTable";
import { Detail } from "./Detail";
import { FlowDiagram } from "./FlowDiagram";
import { groupState, LATE_AFTER_S, totalRate, verdict, worst } from "./model";
import { useSelection } from "./selection";
import { TopicsTable } from "./TopicsTable";
import { useStreamText } from "./text";

/** Event streams: verdict → tiles → flow → selected topic or consumer → topics and consumers. */
export function EventStreams() {
  const x = useStreamText();
  const { t } = x;
  const q = useEventStreams();
  const qc = useQueryClient();
  const [sel, setSel] = useSelection();
  const v = q.data;

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description", { seconds: v?.interval_seconds || 15 })}
        actions={
          <Button onClick={() => qc.invalidateQueries({ queryKey: ["event-streams"] })}>
            <RefreshCw aria-hidden className="size-4" />
            {t("refresh")}
          </Button>
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError || !v ? (
        <ErrorState error={q.error} />
      ) : (
        <Body v={v} sel={sel} onSelect={setSel} />
      )}
    </>
  );
}

function Body({ v, sel, onSelect }: { v: View; sel: ReturnType<typeof useSelection>[0]; onSelect: ReturnType<typeof useSelection>[1] }) {
  const x = useStreamText();
  const { t } = x;
  const r = verdict(v);
  const [status, headline, detail]: [Freshness, string, string] =
    r.kind === "notConfigured"
      ? ["unknown", t("verdictNotConfigured"), t("verdictNotConfiguredDetail")]
      : r.kind === "unreachable"
        ? ["stopped", t("verdictUnreachable"), r.error]
        : r.kind === "collecting"
          ? ["unknown", t("verdictCollecting"), ""]
          : r.kind === "stale"
            ? ["late", t("verdictStale"), t("verdictStaleDetail", { at: x.time(r.at), error: r.error })]
            : r.kind === "ok"
              ? ["ok", t("verdictOk", { consumers: r.consumers, topics: r.topics }), t("verdictRateDetail", { seconds: LATE_AFTER_S })]
              : [worst(r.problems.map((p) => p.status)), t("verdictProblems", { count: r.problems.length, first: x.problem(r.problems[0]!) }), r.problems.slice(1, 4).map(x.problem).join(" · ")];

  const controller = v.brokers.find((b) => b.controller);
  const keepingUp = v.groups.filter((g) => groupState(g) === "ok").length;
  const partitions = v.topics.reduce((s, tp) => s + tp.partitions, 0);
  const missing = v.topics.reduce((s, tp) => s + tp.under_replicated, 0);
  const rate = totalRate(v.topics);

  return (
    <>
      <Verdict status={status} detail={detail || undefined}>
        {headline}
      </Verdict>
      {v.at && (
        <>
          <div className="mb-[var(--d-gap-l)] grid gap-[var(--d-gap)] sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label={t("tileBrokers")} value={v.brokers.length} hint={controller ? t("tileBrokersHint", { host: controller.host }) : undefined} icon={Server} />
            <StatTile label={t("tileThroughput")} value={rate === null ? "—" : formatNumber(rate, { maximumFractionDigits: 0 })} hint={t("tileThroughputHint")} icon={Activity} />
            <StatTile label={t("tileConsumers")} value={`${keepingUp}`} hint={t("tileConsumersHint", { total: v.groups.length })} tone={keepingUp < v.groups.length ? "bad" : undefined} icon={Users} />
            <StatTile label={t("tileReplicas")} value={missing} hint={t("tileReplicasHint", { partitions })} tone={missing > 0 ? "bad" : undefined} icon={ShieldAlert} />
          </div>
          <Container title={t("flowTitle")} description={t("flowDescription")}>
            <FlowDiagram v={v} onSelect={onSelect} />
          </Container>
          {sel && (
            <div className="mt-[var(--d-gap-l)]">
              <Detail v={v} sel={sel} onSelect={onSelect} />
            </div>
          )}
          <div className="mt-[var(--d-gap-l)]">
            <ConsumersTable groups={v.groups} selected={sel} onSelect={onSelect} />
          </div>
          <div className="mt-[var(--d-gap-l)]">
            <TopicsTable topics={v.topics} selected={sel} onSelect={onSelect} />
          </div>
        </>
      )}
    </>
  );
}
