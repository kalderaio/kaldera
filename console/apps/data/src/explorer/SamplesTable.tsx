/** Raw samples, 50 rows a page, newest first, so a long query never puts thousands of rows in the page. */
import { useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { formatDateTime, formatNumber, type Observation } from "@openkaldera/sdk";
import { Pagination, Table, Td, Th } from "@openkaldera/ui";
import { dataMessages } from "../messages";
import { pageOf } from "./paging";

export function SamplesTable({ rows }: { rows: Observation[] }) {
  const t = useT(dataMessages);
  const [page, setPage] = useState(1);
  const p = pageOf(rows, page);
  return (
    <>
      <p className="pb-2 text-xs text-fg-muted">{t("rowsHint")}</p>
      <Table label={t("samples")}>
        <thead>
          <tr>
            <Th>{t("time")}</Th>
            <Th align="right">{t("sequence")}</Th>
            <Th align="right">{t("value")}</Th>
            <Th>{t("unit")}</Th>
          </tr>
        </thead>
        <tbody>
          {p.rows.map((o) => (
            <tr key={o.seq} className="hover:bg-surface-2/60">
              <Td className="text-fg-muted">{formatDateTime(o.time)}</Td>
              <Td align="right" mono>
                {formatNumber(o.seq)}
              </Td>
              <Td align="right">{o.value}</Td>
              <Td className="text-fg-muted">{o.unit}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className="flex items-center gap-3 border-t border-line pt-2 text-xs text-fg-muted">
        <span>{t("rowsRange", { from: (p.page - 1) * 50 + 1, to: (p.page - 1) * 50 + p.rows.length, count: rows.length })}</span>
        <Pagination page={p.page} pageCount={p.pageCount} onChange={setPage} />
      </div>
    </>
  );
}
