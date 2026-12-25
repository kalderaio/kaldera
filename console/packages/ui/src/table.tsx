import { clsx } from "clsx";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { EmptyState, inputClass, Loading } from "./primitives";

export type Column<T> = {
  id: string;
  header: ReactNode;
  cell: (item: T) => ReactNode;
  /** Value used for sorting. Columns without it cannot be sorted. */
  sortValue?: (item: T) => string | number;
  align?: "left" | "right";
  width?: string;
};

export type SortState = { columnId: string; descending: boolean } | null;

export type CollectionQuery<T> = {
  filterText: string;
  /** Text searched by the filter. Defaults to every string or number field of the item. */
  filterValue?: (item: T) => string;
  sort: SortState;
  columns: Column<T>[];
  page: number;
  pageSize: number;
};

export type CollectionResult<T> = { items: T[]; filteredCount: number; pageCount: number; page: number };

function defaultFilterValue(item: unknown): string {
  if (item === null || typeof item !== "object") return String(item ?? "");
  return Object.values(item as Record<string, unknown>)
    .filter((v) => typeof v === "string" || typeof v === "number")
    .join(" ");
}

/** Filter, sort and paginate. */
export function applyCollection<T>(all: T[], q: CollectionQuery<T>): CollectionResult<T> {
  const needle = q.filterText.trim().toLowerCase();
  const fv = q.filterValue ?? defaultFilterValue;
  let items = needle === "" ? all : all.filter((it) => fv(it).toLowerCase().includes(needle));
  const col = q.sort ? q.columns.find((c) => c.id === q.sort!.columnId) : undefined;
  if (col?.sortValue) {
    const sv = col.sortValue;
    const dir = q.sort!.descending ? -1 : 1;
    items = [...items].sort((a, b) => {
      const x = sv(a);
      const y = sv(b);
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return String(x).localeCompare(String(y), undefined, { numeric: true }) * dir;
    });
  }
  const pageCount = Math.max(1, Math.ceil(items.length / q.pageSize));
  const page = Math.min(Math.max(1, q.page), pageCount);
  const start = (page - 1) * q.pageSize;
  return { items: items.slice(start, start + q.pageSize), filteredCount: items.length, pageCount, page };
}

/**
 * A list page's table: header with counter and actions, text filter, sortable columns, pagination and optional
 * selection, so every app's lists behave the same way.
 */
export function DataTable<T>({
  items,
  columns,
  trackBy,
  title,
  description,
  actions,
  filterPlaceholder,
  filterValue,
  pageSize = 20,
  selectionType,
  selectedItems = [],
  onSelectionChange,
  loading,
  loadingText,
  empty,
  defaultSort = null,
  label,
  rowLabel,
}: {
  items: T[];
  columns: Column<T>[];
  trackBy: (item: T) => string;
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  filterPlaceholder?: string;
  filterValue?: (item: T) => string;
  pageSize?: number;
  selectionType?: "single" | "multi";
  selectedItems?: T[];
  onSelectionChange?: (items: T[]) => void;
  loading?: boolean;
  loadingText?: string;
  empty?: ReactNode;
  defaultSort?: SortState;
  label: string;
  /** Names a row for its selection control; defaults to trackBy. */
  rowLabel?: (item: T) => string;
}) {
  const [filterText, setFilterText] = useState("");
  const [sort, setSort] = useState<SortState>(defaultSort);
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [filterText]);

  const result = useMemo(
    () => applyCollection(items, { filterText, filterValue, sort, columns, page, pageSize }),
    [items, filterText, filterValue, sort, columns, page, pageSize],
  );
  const selectedIds = new Set(selectedItems.map(trackBy));
  const toggle = (item: T) => {
    if (!onSelectionChange) return;
    const id = trackBy(item);
    if (selectionType === "single") onSelectionChange(selectedIds.has(id) ? [] : [item]);
    else onSelectionChange(selectedIds.has(id) ? selectedItems.filter((s) => trackBy(s) !== id) : [...selectedItems, item]);
  };
  const allOnPage = result.items.length > 0 && result.items.every((it) => selectedIds.has(trackBy(it)));

  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-[var(--d-gap-s)] px-[var(--d-pad)] pb-[min(0.5rem,var(--d-gap-s))] pt-[min(1rem,var(--d-pad))]">
          <div className="min-w-0">
            {title && (
              <h2 className="type-heading text-fg">
                {title}
                <span className="ml-1.5 font-normal text-fg-muted">
                  ({selectedItems.length > 0 ? `${selectedItems.length}/${items.length}` : items.length})
                </span>
              </h2>
            )}
            {description && <p className="mt-0.5 text-sm text-fg-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="flex flex-wrap items-center gap-[var(--d-gap-s)] px-[var(--d-pad)] pb-[min(0.75rem,var(--d-pad))] pt-[min(0.5rem,var(--d-gap-s))]">
        <div className="relative min-w-0 flex-1 md:max-w-md">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
          <input
            type="search"
            aria-label={format(uiMessages, "filterOf", { label })}
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={filterPlaceholder}
            className={clsx(inputClass, "ps-9")}
          />
        </div>
        {filterText && (
          <span aria-live="polite" className="text-sm tabular-nums text-fg-muted">
            {format(uiMessages, "matches", { count: result.filteredCount })}
          </span>
        )}
        <Pagination page={result.page} pageCount={result.pageCount} onChange={setPage} label={label} />
      </div>
      <div className="relative overflow-x-auto border-t border-line">
        <table aria-label={label} className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {selectionType && (
                <th scope="col" className="w-10 border-b border-line px-[var(--d-cell-x)] py-[var(--d-cell-y)]">
                  {selectionType === "single" && <span className="sr-only">{format(uiMessages, "selectColumn")}</span>}
                  {selectionType === "multi" && (
                    <input
                      type="checkbox"
                      aria-label={format(uiMessages, "selectAll")}
                      checked={allOnPage}
                      onChange={() =>
                        onSelectionChange?.(
                          allOnPage
                            ? selectedItems.filter((s) => !result.items.some((it) => trackBy(it) === trackBy(s)))
                            : [...selectedItems, ...result.items.filter((it) => !selectedIds.has(trackBy(it)))],
                        )
                      }
                      className="size-4 accent-accent"
                    />
                  )}
                </th>
              )}
              {columns.map((c) => {
                const active = sort?.columnId === c.id;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    style={c.width ? { width: c.width } : undefined}
                    aria-sort={active ? (sort!.descending ? "descending" : "ascending") : undefined}
                    className={clsx(
                      "border-b border-line px-[var(--d-cell-x)] py-[var(--d-cell-y)] text-xs font-semibold text-fg-muted",
                      c.align === "right" ? "text-end" : "text-start",
                    )}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => setSort(active ? { columnId: c.id, descending: !sort!.descending } : { columnId: c.id, descending: false })}
                        aria-label={typeof c.header === "string" ? format(uiMessages, "sortBy", { column: c.header }) : undefined}
                        className={clsx("-mx-1 inline-flex min-h-6 items-center gap-1 rounded px-1 hover:text-fg", active && "text-fg")}
                      >
                        {c.header}
                        {active ? (
                          sort!.descending ? <ArrowDown aria-hidden className="size-3.5" /> : <ArrowUp aria-hidden className="size-3.5" />
                        ) : (
                          <ArrowUpDown aria-hidden className="size-3.5 text-fg-subtle" />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {!loading &&
              result.items.map((it) => {
                const id = trackBy(it);
                const selected = selectedIds.has(id);
                return (
                  <tr key={id} aria-selected={selectionType ? selected : undefined} className={clsx(selected ? "bg-accent-soft" : "hover:bg-surface-2/60")}>
                    {selectionType && (
                      <td className="border-b border-line px-[var(--d-cell-x)] py-[var(--d-cell-y)]">
                        <input
                          type={selectionType === "single" ? "radio" : "checkbox"}
                          aria-label={format(uiMessages, "selectRow", { id: rowLabel ? rowLabel(it) : id })}
                          checked={selected}
                          onChange={() => toggle(it)}
                          className="size-4 accent-accent"
                        />
                      </td>
                    )}
                    {columns.map((c) => (
                      <td key={c.id} className={clsx("border-b border-line px-[var(--d-cell-x)] py-[var(--d-cell-y)] align-middle leading-[var(--d-leading)] text-fg tabular-nums", c.align === "right" && "text-end")}>
                        {c.cell(it)}
                      </td>
                    ))}
                  </tr>
                );
              })}
          </tbody>
        </table>
        {loading && <Loading label={loadingText} />}
        {!loading && result.filteredCount === 0 &&
          (filterText ? (
            <EmptyState title={format(uiMessages, "noMatches")} description={format(uiMessages, "noMatchesBody")} />
          ) : (
            (empty ?? <EmptyState title={format(uiMessages, "noResources")} description={format(uiMessages, "noResourcesBody")} />)
          ))}
      </div>
    </section>
  );
}

const PAGE_BUTTON = "flex size-[var(--d-icon)] items-center justify-center rounded-lg text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50 disabled:hover:bg-transparent";

export function Pagination({ page, pageCount, onChange, label }: { page: number; pageCount: number; onChange: (p: number) => void; label?: string }) {
  return (
    <nav aria-label={label ? format(uiMessages, "paginationOf", { label }) : format(uiMessages, "pagination")} className="ms-auto flex items-center gap-1 text-sm">
      <button
        type="button"
        aria-label={format(uiMessages, "previousPage")}
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
        className={PAGE_BUTTON}
      >
        <ChevronLeft aria-hidden className="size-4" />
      </button>
      <span aria-label={format(uiMessages, "pageOf", { page, count: pageCount })} className="min-w-14 text-center tabular-nums text-fg-muted">
        {page} / {pageCount}
      </span>
      <button
        type="button"
        aria-label={format(uiMessages, "nextPage")}
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
        className={PAGE_BUTTON}
      >
        <ChevronRight aria-hidden className="size-4" />
      </button>
    </nav>
  );
}
