import { useId, useRef, useState, type KeyboardEvent } from "react";
import { format } from "@openkaldera/i18n";
import type { Freshness } from "../freshness";
import { ListFilter, SEARCH_FROM, textMatches } from "../pick";
import { uiMessages } from "../messages";
import { Checkbox } from "../forms";
import { StatusGlyph } from "./status";

export type FlagSeverity = "fault" | "warning" | "info";

/**
 * A quality-flag mark, different in shape per severity: fault a filled diamond, warning a filled triangle,
 * information a hollow circle (information never looks like a problem).
 */
export function FlagMark({ severity, size = 7, className }: { severity: FlagSeverity; size?: number; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 8 8" className={className}>
      {severity === "fault" && <path d="M4 0 L8 4 L4 8 L0 4 Z" fill="var(--c-bad)" />}
      {severity === "warning" && <path d="M4 0.5 L7.8 7.5 L0.2 7.5 Z" fill="var(--c-warn)" />}
      {severity === "info" && <circle cx={4} cy={4} r={3} fill="none" stroke="var(--c-info)" strokeWidth={1.5} />}
    </svg>
  );
}

export type MatrixCell = {
  /** One mark per source, side by side (for example gateway A and B). */
  parts: { key: string; status: Freshness }[];
  /** Accessible name: what the cell is and its state, in words. */
  label: string;
  /** Shown under the grid while the cell is hovered or focused (SID, latency, last arrival). */
  detail?: string;
  /** Draws attention to the cell (for example one source missing what another has). */
  flagged?: boolean;
  /** A corner mark for the most severe quality flag (QC); say it in `label` too. */
  note?: FlagSeverity | null;
  onActivate?: () => void;
};

/**
 * Rows × columns of compact cells (ARIA grid pattern): one tab stop, arrows, Home/End, Ctrl+Home/End; Enter or
 * Space opens a cell. Clickable cells hold a button so the role-based cursor applies. Each cell has a name in
 * words and a shape per state, so colour never carries the meaning alone.
 */
export function StatusMatrix({
  label,
  rowHeader,
  rows: all,
  columns,
  cell,
  emptyLabel,
}: {
  label: string;
  rowHeader: string;
  rows: { key: string; label: string; sublabel?: string }[];
  columns: { key: string; label: string }[];
  cell: (row: string, column: string) => MatrixCell | null;
  /** Accessible name of an empty cell, given its row and column labels. */
  emptyLabel: (row: string, column: string) => string;
}) {
  const helpId = useId();
  const grid = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<[number, number]>([0, 0]);
  const [detail, setDetail] = useState("");
  const [query, setQuery] = useState("");
  const [problems, setProblems] = useState(false);
  const wrong = (row: string) => columns.some((c) => {
    const m = cell(row, c.key);
    return !!m && (m.flagged || m.note === "fault" || m.note === "warning" || m.parts.some((p) => p.status !== "ok"));
  });
  const rows = all.filter((r) => textMatches(query, `${r.label} ${r.sublabel ?? ""}`) && (!problems || wrong(r.key)));
  const [r0, c0] = [Math.min(active[0], rows.length - 1), Math.min(active[1], columns.length - 1)];

  const focusCell = (r: number, c: number) => {
    const rr = Math.max(0, Math.min(rows.length - 1, r));
    const cc = Math.max(0, Math.min(columns.length - 1, c));
    setActive([rr, cc]);
    grid.current?.querySelector<HTMLElement>(`[data-cell="${rr}:${cc}"]`)?.focus();
  };
  const onKey = (e: KeyboardEvent, r: number, c: number, m: MatrixCell | null) => {
    const last = columns.length - 1;
    const map: Record<string, [number, number]> = {
      ArrowRight: [r, c + 1],
      ArrowLeft: [r, c - 1],
      ArrowDown: [r + 1, c],
      ArrowUp: [r - 1, c],
      Home: e.ctrlKey ? [0, 0] : [r, 0],
      End: e.ctrlKey ? [rows.length - 1, last] : [r, last],
      PageDown: [r + 10, c],
      PageUp: [r - 10, c],
    };
    if (e.key in map) {
      e.preventDefault();
      focusCell(...map[e.key]!);
    } else if ((e.key === "Enter" || e.key === " ") && m?.onActivate && (e.target as HTMLElement).getAttribute("role") === "gridcell") {
      e.preventDefault();
      m.onActivate();
    }
  };

  return (
    <div>
      {all.length > SEARCH_FROM && (
        <div className="mb-2 flex flex-wrap items-center gap-[var(--d-gap-s)]">
          <ListFilter count={all.length} value={query} onChange={setQuery} />
          <Checkbox size="xs" checked={problems} onChange={setProblems}>
            {format(uiMessages, "matrixProblems")}
          </Checkbox>
          <span role="status" className="text-xs tabular-nums text-fg-muted">{format(uiMessages, "pickCount", { count: rows.length, total: all.length })}</span>
        </div>
      )}
      <div className="relative max-h-[70dvh] scroll-pt-8 overflow-auto">
        <div
          ref={grid}
          role="grid"
          aria-label={label}
          aria-describedby={helpId}
          aria-rowcount={rows.length + 1}
          aria-colcount={columns.length + 1}
          className="inline-grid min-w-full gap-px text-xs"
          style={{ gridTemplateColumns: `minmax(7rem, max-content) repeat(${columns.length}, minmax(2.25rem, max-content))` }}
        >
          <div role="row" aria-rowindex={1} className="sticky top-0 z-20 col-span-full grid grid-cols-subgrid bg-surface">
            <span role="columnheader" aria-colindex={1} className="sticky start-0 bg-surface px-2 py-1 text-start font-medium text-fg-muted">
              {rowHeader}
            </span>
            {columns.map((c, ci) => (
              <span key={c.key} role="columnheader" aria-colindex={ci + 2} className="px-1 py-1 text-center font-mono font-medium text-fg-muted">
                {c.label}
              </span>
            ))}
          </div>
          {rows.map((row, ri) => (
            <div key={row.key} role="row" aria-rowindex={ri + 2} className="col-span-full grid grid-cols-subgrid">
              <span role="rowheader" aria-colindex={1} className="sticky start-0 z-10 flex items-baseline gap-2 bg-surface px-2 py-0.5" title={row.sublabel}>
                <span className="font-mono font-medium text-fg">{row.label}</span>
                {row.sublabel && <span className="truncate text-fg-muted">{row.sublabel}</span>}
              </span>
              {columns.map((col, ci) => {
                const m = cell(row.key, col.key);
                const isActive = ri === r0 && ci === c0;
                const name = m?.label ?? emptyLabel(row.label, col.label);
                const show = () => setDetail(m?.detail ?? name);
                const marks = (
                  <span className="relative flex items-center justify-center gap-0.5">
                    {m ? m.parts.map((p) => <StatusGlyph key={p.key} status={p.status} size={11} />) : <span aria-hidden className="text-fg-subtle">·</span>}
                    {m?.note && <FlagMark severity={m.note} className="absolute -end-1.5 -top-1.5" />}
                  </span>
                );
                return m?.onActivate ? (
                  <span key={col.key} role="gridcell" aria-colindex={ci + 2} className="flex">
                    <button
                      type="button"
                      data-compact=""
                      data-cell={`${ri}:${ci}`}
                      tabIndex={isActive ? 0 : -1}
                      aria-label={name}
                      title={m.detail}
                      onFocus={() => {
                        setActive([ri, ci]);
                        show();
                      }}
                      onMouseEnter={show}
                      onKeyDown={(e) => onKey(e, ri, ci, m)}
                      onClick={m.onActivate}
                      className={`flex h-6 w-full items-center justify-center rounded px-1 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent ${m.flagged ? "ring-1 ring-warn" : ""}`}
                    >
                      {marks}
                    </button>
                  </span>
                ) : (
                  <span
                    key={col.key}
                    role="gridcell"
                    aria-colindex={ci + 2}
                    aria-label={name}
                    data-cell={`${ri}:${ci}`}
                    tabIndex={isActive ? 0 : -1}
                    title={m?.detail}
                    onFocus={() => {
                      setActive([ri, ci]);
                      show();
                    }}
                    onMouseEnter={show}
                    onKeyDown={(e) => onKey(e, ri, ci, m)}
                    className={`flex h-6 items-center justify-center rounded px-1 focus-visible:outline-2 focus-visible:outline-accent ${m?.flagged ? "ring-1 ring-warn" : ""}`}
                  >
                    {marks}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p id={helpId} className="sr-only">
        {format(uiMessages, "matrixHelp")}
      </p>
      <p aria-hidden className="mt-2 min-h-5 font-mono text-xs text-fg-muted">
        {detail}
      </p>
    </div>
  );
}
