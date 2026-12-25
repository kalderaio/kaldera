/** Every stream, the stopped and late first, with its newest data, where it stops, why, and its quality flags. */
import { formatDateTime, useT } from "@kalderaio/app-sdk";
import type { HealthReport, QcReport } from "@kalderaio/sdk";
import { ageSeconds, Button, Container, shortDuration, StatusBadge, Table, TableFooter, Td, Th, type Freshness } from "@kalderaio/ui";
import { streamHealthMessages } from "../messages";
import { streamFlags, streamStatus } from "../model";
import { FlagList } from "../shared/flags";
import { HOP_KEY } from "../shared/labels";

export function StreamList({ report, qc, at, now, onSelect }: { report: HealthReport; qc?: QcReport; at: number; now: number; onSelect: (sid: string) => void }) {
  const t = useT(streamHealthMessages);
  const order: Freshness[] = ["stopped", "unknown", "late", "ok"];
  const rows = [...report.streams].sort((a, b) => order.indexOf(streamStatus(a, at)) - order.indexOf(streamStatus(b, at)) || a.sid.localeCompare(b.sid));
  return (
    <Container title={t("list")} flush>
      <Table label={t("list")}>
        <thead>
          <tr>
            <Th>{t("stream")}</Th>
            <Th>{t("state")}</Th>
            <Th>{t("newest")}</Th>
            <Th>{t("stopsAt")}</Th>
            <Th>{t("rootCause")}</Th>
            <Th>{t("qualityTitle")}</Th>
            <Th>
              <span className="sr-only">{t("inspect")}</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.sid}>
              <Td mono>{s.sid}</Td>
              <Td>
                <StatusBadge status={streamStatus(s, at)} />
              </Td>
              <Td>
                <span title={s.archive_last_end ? formatDateTime(s.archive_last_end) : undefined}>{s.archive_last_end ? t("ago", { time: shortDuration(ageSeconds(s.archive_last_end, now) ?? 0) }) : t("hopNone")}</span>
              </Td>
              <Td>{s.stops_at ? t(HOP_KEY[s.stops_at]) : ""}</Td>
              <Td mono>{s.root_cause ?? ""}</Td>
              <Td>
                <FlagList flags={streamFlags(s, qc)} />
              </Td>
              <Td>
                <Button size="sm" onClick={() => onSelect(s.sid)} aria-label={t("inspectStream", { sid: s.sid })}>
                  {t("inspect")}
                </Button>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <TableFooter shown={rows.length} total={rows.length} noun={t("streamsNoun")} />
    </Container>
  );
}
