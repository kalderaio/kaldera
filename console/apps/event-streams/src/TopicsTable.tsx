import { formatNumber } from "@openkaldera/i18n";
import type { StreamTopic } from "@openkaldera/sdk";
import { Container, Sparkline, StatusBadge, Table, Td, Th } from "@openkaldera/ui";
import { topicState } from "./model";
import { useStreamText } from "./text";
import type { Selection } from "./selection";

export function TopicsTable({ topics, selected, onSelect }: { topics: StreamTopic[]; selected: Selection; onSelect: (s: Selection) => void }) {
  const x = useStreamText();
  const { t } = x;
  return (
    <Container title={t("topicsTitle")} description={t("topicsDescription")} flush>
      <Table label={t("topicsTitle")}>
        <thead>
          <tr>
            <Th>{t("colTopic")}</Th>
            <Th>{t("colCarries")}</Th>
            <Th align="right">{t("colPartitions")}</Th>
            <Th align="right">{t("colReplication")}</Th>
            <Th align="right">{t("colRetention")}</Th>
            <Th align="right">{t("colRetained")}</Th>
            <Th align="right">{t("colRate")}</Th>
            <Th>{t("colTrend")}</Th>
            <Th>{t("colState")}</Th>
          </tr>
        </thead>
        <tbody>
          {topics.map((tp) => {
            const s = topicState(tp);
            const active = selected?.kind === "topic" && selected.id === tp.name;
            return (
              <tr key={tp.name} className={active ? "bg-accent-soft" : undefined}>
                <Td mono>
                  <button type="button" className="text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => onSelect(active ? null : { kind: "topic", id: tp.name })} aria-expanded={active}>
                    {tp.name}
                  </button>
                </Td>
                <Td className="text-fg-muted">{x.carries(tp.name)}</Td>
                <Td align="right" className="tabular-nums">
                  {tp.partitions}
                </Td>
                <Td align="right" className={`tabular-nums ${tp.under_replicated > 0 ? "font-medium text-warn" : ""}`}>
                  {tp.replication_factor}
                </Td>
                <Td align="right">{x.retention(tp.retention_ms)}</Td>
                <Td align="right" className="tabular-nums">
                  {formatNumber(tp.retained)}
                </Td>
                <Td align="right" className="tabular-nums font-medium">
                  {x.rate(tp.rate)}
                </Td>
                <Td>
                  {tp.series.length > 1 ? (
                    <Sparkline values={tp.series.map((p) => p.v)} label={t("rateTrend")} width={120} height={24} tone={s.status === "ok" ? "accent" : "warn"} formatValue={(v) => x.rate(v)} />
                  ) : (
                    <span className="text-xs text-fg-subtle">{t("collecting")}</span>
                  )}
                </Td>
                <Td>
                  <StatusBadge status={s.status}>{x.state(s.status)}</StatusBadge>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Container>
  );
}
