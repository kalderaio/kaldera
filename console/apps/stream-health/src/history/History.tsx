/** Incidents that closed, newest first: ten at a time, the rest a click away. */
import { useState } from "react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { useIncidentHistory } from "@openkaldera/sdk";
import { ageSeconds, Button, Container, EmptyState, ErrorState, shortDuration, Table, TableFooter, Td, Th } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { Resource } from "../shared/Resource";

const FIRST = 10;
const MAX = 50;

export function History({ now }: { now: number }) {
  const t = useT(streamHealthMessages);
  const history = useIncidentHistory();
  const [all, setAll] = useState(false);
  const rows = history.data ?? [];
  const shown = rows.slice(0, all ? MAX : FIRST);
  return (
    <Container title={t("historyTitle")} description={t("historyDescription")} flush>
      {history.isError ? (
        <ErrorState error={history.error} onRetry={() => history.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("noHistory")} description={t("noHistoryBody")} />
      ) : (
        <>
          <Table label={t("historyTitle")}>
            <thead>
              <tr>
                <Th>{t("incident")}</Th>
                <Th>{t("rootCause")}</Th>
                <Th>{t("opened")}</Th>
                <Th>{t("resolved")}</Th>
                <Th align="right">{t("duration")}</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((inc) => (
                <tr key={`${inc.key}-${inc.opened_at}`}>
                  <Td>
                    <span className="block font-medium">
                      <Resource r={inc.root} />
                    </span>
                    <span className="text-xs text-fg-muted">{inc.owner ? t("owner", { owner: inc.owner }) : t("noOwner")}</span>
                  </Td>
                  <Td>{inc.reason}</Td>
                  <Td className="whitespace-nowrap">
                    <span title={formatDateTime(inc.opened_at)}>{t("ago", { time: shortDuration(ageSeconds(inc.opened_at, now) ?? 0) })}</span>
                  </Td>
                  <Td className="whitespace-nowrap">{inc.resolved_at ? <span title={formatDateTime(inc.resolved_at)}>{t("ago", { time: shortDuration(ageSeconds(inc.resolved_at, now) ?? 0) })}</span> : ""}</Td>
                  <Td align="right">{inc.resolved_at ? shortDuration((Date.parse(inc.resolved_at) - Date.parse(inc.opened_at)) / 1000) : ""}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="flex items-center justify-between gap-[var(--d-gap-s)]">
            <TableFooter shown={shown.length} total={rows.length} noun={t("historyNoun")} />
            {rows.length > FIRST && (
              <Button size="sm" variant="ghost" className="me-4" onClick={() => setAll((a) => !a)}>
                {all ? t("showFewer") : t("showAll", { count: Math.min(rows.length, MAX) })}
              </Button>
            )}
          </div>
        </>
      )}
    </Container>
  );
}
