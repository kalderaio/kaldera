/**
 * Raw samples behind a disclosure (remembered for the session), 50 rows a page, newest first, so a long query never
 * puts thousands of rows in the page.
 */
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import clsx from "clsx";
import { useT } from "@kalderaio/app-sdk";
import { formatDateTime, formatNumber, type Observation } from "@kalderaio/sdk";
import { Card, EmptyState, Pagination, Table, Td, Th } from "@kalderaio/ui";
import { dataMessages } from "../messages";
import { pageOf } from "./paging";

const SHOW_KEY = "kal.data.showRows";

function initialShown(): boolean {
  try {
    return sessionStorage.getItem(SHOW_KEY) === "1";
  } catch {
    return false;
  }
}

export function SamplesTable({ rows, loaded }: { rows: Observation[]; loaded: boolean }) {
  const t = useT(dataMessages);
  const [shown, setShown] = useState(initialShown);
  const [page, setPage] = useState(1);
  const toggle = () => {
    setShown((s) => {
      try {
        sessionStorage.setItem(SHOW_KEY, s ? "0" : "1");
      } catch {
        /* storage unavailable: the choice lasts for this page */
      }
      return !s;
    });
  };
  const p = pageOf(rows, page);
  // Nothing to list: the chart already says the range is empty.
  if (loaded && rows.length === 0) return null;

  return (
    <Card className="mt-6">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls="data-samples"
        onClick={toggle}
        className="flex w-full items-center gap-2 rounded-xl px-5 py-3 text-start hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ChevronRight aria-hidden className={clsx("size-4 shrink-0 text-fg-muted transition-transform", shown && "rotate-90")} />
        <span className="type-subheading text-fg">{t("showRows", { count: rows.length })}</span>
        <span className="ms-auto text-xs text-fg-muted max-sm:hidden">{t("rowsHint")}</span>
      </button>
      {shown && (
        <div id="data-samples" className="border-t border-line">
          {rows.length === 0 ? (
            <EmptyState title={t("querying")} description={t("loadingSamples")} />
          ) : (
            <>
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
              <div className="flex items-center gap-3 border-t border-line px-5 py-2 text-xs text-fg-muted">
                <span>{t("rowsRange", { from: (p.page - 1) * 50 + 1, to: (p.page - 1) * 50 + p.rows.length, count: rows.length })}</span>
                <Pagination page={p.page} pageCount={p.pageCount} onChange={setPage} />
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
