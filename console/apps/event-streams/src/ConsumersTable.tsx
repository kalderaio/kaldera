import { formatNumber } from "@openkaldera/i18n";
import type { ConsumerGroup, ConsumerTopic } from "@openkaldera/sdk";
import { Container, EmptyState, Sparkline, StatusBadge, Table, Td, Th } from "@openkaldera/ui";
import { consumerState } from "./model";
import { useStreamText } from "./text";
import type { Selection } from "./selection";

/** One row per group and topic it reads: a group reading two topics has two rows. */
export function ConsumersTable({ groups, selected, onSelect }: { groups: ConsumerGroup[]; selected: Selection; onSelect: (s: Selection) => void }) {
  const x = useStreamText();
  const { t } = x;
  const rows: { g: ConsumerGroup; c: ConsumerTopic | null }[] = groups.flatMap((g) =>
    g.topics.length > 0 ? g.topics.map((c): { g: ConsumerGroup; c: ConsumerTopic | null } => ({ g, c })) : [{ g, c: null }],
  );
  return (
    <Container title={t("consumersTitle")} description={t("consumersDescription")} flush>
      {rows.length === 0 ? (
        <div className="p-[var(--d-pad)]">
          <EmptyState title={t("noConsumers")} description={t("consumersDescription")} />
        </div>
      ) : (
        <Table label={t("consumersTitle")}>
          <thead>
            <tr>
              <Th>{t("colGroup")}</Th>
              <Th>{t("colTopic")}</Th>
              <Th align="right">{t("colMembers")}</Th>
              <Th align="right">{t("colLag")}</Th>
              <Th align="right">{t("colBehind")}</Th>
              <Th align="right">{t("colConsumed")}</Th>
              <Th>{t("colLagTrend")}</Th>
              <Th>{t("colState")}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ g, c }) => {
              const s = c ? consumerState(g, c) : { status: "unknown" as const, issue: null };
              const active = selected?.kind === "group" && selected.id === g.id;
              return (
                <tr key={`${g.id}/${c?.topic ?? ""}`} className={active ? "bg-accent-soft" : undefined}>
                  <Td mono>
                    <button type="button" className="text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => onSelect(active ? null : { kind: "group", id: g.id })} aria-expanded={active}>
                      {g.id}
                    </button>
                  </Td>
                  <Td mono className="text-fg-muted">
                    {c?.topic ?? "—"}
                  </Td>
                  <Td align="right" className={`tabular-nums ${g.members === 0 ? "font-medium text-bad" : ""}`}>
                    {g.members}
                  </Td>
                  <Td align="right" className="tabular-nums">
                    {c ? formatNumber(c.lag) : "—"}
                    {c && c.uncommitted > 0 && <div className="text-xs text-fg-subtle">{t("uncommitted", { count: c.uncommitted })}</div>}
                    {c && c.expired > 0 && <div className="text-xs font-medium text-bad">{t("expired", { count: c.expired })}</div>}
                  </Td>
                  <Td align="right" className={`tabular-nums font-medium ${s.status === "late" ? "text-warn" : s.status === "stopped" ? "text-bad" : ""}`}>
                    {c ? x.behind(c.lag_seconds) : "—"}
                  </Td>
                  <Td align="right" className="tabular-nums">
                    {c ? x.rate(c.rate) : "—"}
                  </Td>
                  <Td>
                    {c && c.series.length > 1 ? (
                      <Sparkline
                        values={c.series.map((p) => p.v)}
                        label={t("lagTrend", { group: g.id, topic: c.topic })}
                        width={120}
                        height={24}
                        tone={s.status === "stopped" ? "bad" : s.status === "late" ? "warn" : "accent"}
                        formatValue={(v) => t("messages", { count: Math.round(v) })}
                      />
                    ) : (
                      <span className="text-xs text-fg-subtle">{t("collecting")}</span>
                    )}
                  </Td>
                  <Td>
                    <StatusBadge status={s.status}>{s.issue === "noMembers" && s.status === "unknown" ? t("stateIdle") : x.state(s.status)}</StatusBadge>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Container>
  );
}
