import { useEffect, useState } from "react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { Pagination } from "./table";
import { fieldClass } from "./primitives";

export const PAGE_SIZES = [25, 50, 100] as const;

/**
 * A table footer for long lists ("26–50 of 312 events", rows per page, previous and next); with usePaged for
 * lists held in the browser, or with a server's offset and total.
 */
export function Pager({
  page,
  pageSize,
  total,
  noun,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: number;
  total: number;
  noun: string;
  onPage: (p: number) => void;
  onPageSize?: (n: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line px-5 py-2.5 text-xs text-fg-muted">
      <span role="status" aria-live="polite" className="tabular-nums">
        {format(uiMessages, "showingRange", { from, to, total, noun })}
      </span>
      {onPageSize && (
        <label className="flex items-center gap-2 whitespace-nowrap">
          {format(uiMessages, "pageSize")}
          <select
            value={pageSize}
            onChange={(e) => onPageSize(Number(e.target.value))}
            className={`${fieldClass} text-xs`}
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      {pageCount > 1 && <Pagination page={Math.min(page, pageCount)} pageCount={pageCount} onChange={onPage} />}
    </div>
  );
}

/**
 * Pages a list held in the browser. The page goes back to the first whenever `resetKey` changes (a filter), and
 * stays within range when the list shrinks.
 */
export function usePaged<T>(items: T[], resetKey: string, initialSize = 25) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialSize);
  useEffect(() => setPage(1), [resetKey, pageSize]);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pageCount);
  return {
    rows: items.slice((current - 1) * pageSize, current * pageSize),
    pager: { page: current, pageSize, total: items.length, onPage: setPage, onPageSize: setPageSize },
  };
}
