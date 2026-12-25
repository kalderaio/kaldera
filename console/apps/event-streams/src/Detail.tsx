import type { ReactNode } from "react";
import { X } from "lucide-react";
import { formatNumber } from "@openkaldera/i18n";
import type { ConsumerGroup, ConsumerTopic, EventStreams } from "@openkaldera/sdk";
import { Container, IconButton, Sparkline, StatusBadge } from "@openkaldera/ui";
import { consumerState, KNOWN_TOPICS, topicState, UNGROUPED_READERS } from "./model";
import { useStreamText } from "./text";
import type { Selection } from "./selection";

/** The selected topic or consumer: its facts and its last 30 minutes. */
export function Detail({ v, sel, onSelect }: { v: EventStreams; sel: NonNullable<Selection>; onSelect: (s: Selection) => void }) {
  const x = useStreamText();
  const { t } = x;
  const close = <IconButton variant="ghost" size="md" icon={X} label={t("close")} onClick={() => onSelect(null)} />;

  if (sel.kind === "topic") {
    const tp = v.topics.find((tt) => tt.name === sel.id);
    if (!tp) return null;
    const s = topicState(tp);
    const readers = v.groups.filter((g) => g.topics.some((c) => c.topic === tp.name));
    const writer = KNOWN_TOPICS[tp.name]?.writer;
    return (
      <Container title={t("detailTitleTopic", { name: tp.name })} description={x.carries(tp.name)} actions={close}>
        <div className="grid gap-[var(--d-gap-l)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <dl className="grid grid-cols-[auto_1fr] gap-x-[var(--d-gap-l)] gap-y-2 text-sm">
            <Fact label={t("colState")}>
              <StatusBadge status={s.status}>{x.state(s.status)}</StatusBadge>
            </Fact>
            <Fact label={t("writtenBy")}>{writer ? x.service(writer) : t("unknownWriter")}</Fact>
            <Fact label={t("readBy")}>
              {[...readers.map((g) => g.id), ...UNGROUPED_READERS.filter((r) => r.topic === tp.name).map((r) => x.service(r.id))].join(", ") || "—"}
            </Fact>
            <Fact label={t("colPartitions")}>{tp.partitions}</Fact>
            <Fact label={t("colReplication")}>{tp.replication_factor}</Fact>
            <Fact label={t("colRetention")}>{x.retention(tp.retention_ms)}</Fact>
            <Fact label={t("retentionBytes")}>{tp.retention_bytes > 0 ? formatNumber(tp.retention_bytes) : t("unlimited")}</Fact>
            <Fact label={t("cleanup")}>{tp.cleanup_policy || "—"}</Fact>
            <Fact label={t("colRetained")}>{t("messages", { count: tp.retained })}</Fact>
            <Fact label={t("totalWritten")}>{t("messages", { count: tp.written })}</Fact>
          </dl>
          <div className="space-y-[min(1.25rem,var(--d-gap-l))]">
            <Trend title={t("rateTrend")} value={x.rate(tp.rate)} values={tp.series.map((p) => p.v)} tone={s.status === "ok" ? "accent" : "warn"} format={(n) => x.rate(n)} />
            {readers.map((g) => {
              const c = g.topics.find((ct) => ct.topic === tp.name)!;
              return <LagTrend key={g.id} g={g} c={c} />;
            })}
          </div>
        </div>
      </Container>
    );
  }

  const g = v.groups.find((gg) => gg.id === sel.id);
  if (!g) return null;
  return (
    <Container title={t("detailTitleGroup", { name: g.id })} description={t("nodeGroup", { state: g.state || "—", members: g.members })} actions={close}>
      <div className="grid gap-[min(1.25rem,var(--d-gap-l))] lg:grid-cols-2">
        {g.topics.map((c) => (
          <LagTrend key={c.topic} g={g} c={c} />
        ))}
      </div>
    </Container>
  );
}

function LagTrend({ g, c }: { g: ConsumerGroup; c: ConsumerTopic }) {
  const x = useStreamText();
  const s = consumerState(g, c);
  return (
    <Trend
      title={x.t("lagTrend", { group: g.id, topic: c.topic })}
      value={`${x.t("messages", { count: c.lag })} · ${x.behind(c.lag_seconds)}`}
      status={<StatusBadge status={s.status}>{x.state(s.status)}</StatusBadge>}
      values={c.series.map((p) => p.v)}
      tone={s.status === "stopped" ? "bad" : s.status === "late" ? "warn" : "accent"}
      format={(n) => x.t("messages", { count: Math.round(n) })}
    />
  );
}

function Trend({ title, value, status, values, tone, format }: { title: string; value: string; status?: ReactNode; values: number[]; tone: "accent" | "warn" | "bad"; format: (n: number) => string }) {
  const x = useStreamText();
  return (
    <figure>
      <figcaption className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs text-fg-muted">
        <span>{title}</span>
        <span className="flex items-center gap-2">
          <span className="text-sm font-semibold tabular-nums text-fg">{value}</span>
          {status}
        </span>
      </figcaption>
      {values.length > 1 ? <Sparkline values={values} label={title} width={520} height={64} tone={tone} formatValue={format} /> : <p className="text-xs text-fg-subtle">{x.t("collecting")}</p>}
    </figure>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 tabular-nums text-fg">{children}</dd>
    </>
  );
}
