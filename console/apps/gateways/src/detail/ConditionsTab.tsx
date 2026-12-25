import { formatDateTime, useT } from "@openkaldera/app-sdk";
import type { GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, Container, shortDuration, StatusBadge, Table, Td, Th, Timeline } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import { layerName } from "../shared";

export function ConditionsTab({ r, now }: { r: GatewayReport; now: number }) {
  const t = useT(gatewaysMessages);
  const from = Math.min(now - 15 * 60_000, ...r.status.conditions.map((c) => Date.parse(c.since)).filter(Number.isFinite));
  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      <Container title={t("conditionsTimeline")} description={t("conditionsTimelineHint")}>
        <Timeline
          label={t("conditionsTimeline")}
          from={from}
          to={now}
          lanes={r.status.conditions.map((c) => ({
            key: c.type,
            label: c.type,
            segments: [{ start: Date.parse(c.since), end: null, status: c.status ? "ok" : "stopped", label: t("conditionSegment", { state: c.status ? t("conditionTrue") : t("conditionFalse"), time: shortDuration(ageSeconds(c.since, now) ?? 0) }) }],
          }))}
        />
      </Container>
      <Container title={t("tabConditions")} flush>
        <Table label={t("tabConditions")}>
          <thead>
            <tr>
              <Th>{t("colCondition")}</Th>
              <Th>{t("colState")}</Th>
              <Th>{t("colReason")}</Th>
              <Th>{t("colLayer")}</Th>
              <Th>{t("colCause")}</Th>
              <Th>{t("colSince")}</Th>
            </tr>
          </thead>
          <tbody>
            {r.status.conditions.map((c) => (
              <tr key={c.type}>
                <Td className="font-medium">{c.type}</Td>
                <Td>
                  <StatusBadge status={c.status ? "ok" : "stopped"}>{c.status ? t("conditionTrue") : t("conditionFalse")}</StatusBadge>
                </Td>
                <Td>
                  <span className="block">{c.reason}</span>
                  {c.message && <span className="text-xs text-fg-muted">{c.message}</span>}
                </Td>
                <Td>{layerName(c.layer)}</Td>
                <Td mono>{c.cause}</Td>
                <Td>
                  <span title={formatDateTime(c.since)}>{t("reportAge", { time: shortDuration(ageSeconds(c.since, now) ?? 0) })}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Container>
    </div>
  );
}
