import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import type { LogLine } from "@openkaldera/sdk";
import { Button, useVirtualList } from "@openkaldera/ui";
import { lineId, type Column } from "./analysis";
import { SeriesGlyph } from "./glyphs";
import { levelLabel, rowTime, useLogsT } from "./text";

const ROW_H_WIDE = 24;
const ROW_H_STACKED = 44;
const HEAD_H = 28;
const WIDTH: Record<Column | "message", string> = { time: "minmax(7.5rem,max-content)", level: "6rem", source: "minmax(8rem,13rem)", message: "minmax(16rem,1fr)" };

const ROW_TONE: Record<string, string> = {
  error: "border-s-bad bg-bad-soft/45",
  warn: "border-s-warn bg-warn-soft/35",
};

/** The text with every case-insensitive match of `q` marked. */
export function Highlight({ text, q }: { text: string; q: string }): ReactNode {
  if (!q) return text;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(needle); i >= 0 && parts.length < 200; i = lower.indexOf(needle, at)) {
    if (i > at) parts.push(text.slice(at, i));
    parts.push(
      <mark key={i} className="rounded-sm bg-warn-soft text-fg ring-1 ring-warn/40">
        {text.slice(i, i + q.length)}
      </mark>,
    );
    at = i + q.length;
  }
  parts.push(text.slice(at));
  return parts;
}

export const fieldsText = (l: LogLine) =>
  [...(l.request_id ? [`request_id=${l.request_id}`] : []), ...Object.entries(l.fields).map(([k, v]) => `${k}=${/\s/.test(v) ? JSON.stringify(v) : v}`)].join(" ");

export type LineTableHandle = { focus: () => void; toTop: () => void };

/**
 * The lines as a dense grid with its own scroll. One row is active (aria-activedescendant): arrows or j/k move it,
 * Enter opens it, Escape closes it. Long lists render only the rows in view, unless lines wrap.
 */
export const LineTable = forwardRef<
  LineTableHandle,
  {
    lines: LogLine[];
    openId: string;
    onOpen: (l: LogLine | null) => void;
    hidden: Column[];
    wrap: boolean;
    showStation: boolean;
    /** Narrow screens: the message under time, level and source, on a second line. */
    stacked?: boolean;
    withDate: boolean;
    q: string;
    hasMore: boolean;
    loadingMore: boolean;
    onLoadOlder: () => void;
    onTop: (atTop: boolean) => void;
    footer?: ReactNode;
  }
>(function LineTable({ lines, openId, onOpen, hidden, wrap, showStation, stacked = false, withDate, q, hasMore, loadingMore, onLoadOlder, onTop, footer }, ref) {
  const t = useLogsT();
  const id = useId();
  const grid = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => lines.map(lineId), [lines]);
  const openIndex = openId ? ids.indexOf(openId) : -1;
  const [cursor, setCursor] = useState(Math.max(0, openIndex));
  const cursorId = ids[cursor];
  const prevTop = useRef(ids[0]);

  // Keep the cursor on the same line when lines arrive on top or the open line changes from outside.
  useLayoutEffect(() => {
    if (openIndex >= 0) setCursor(openIndex);
  }, [openIndex]);
  useLayoutEffect(() => {
    if (prevTop.current !== ids[0] && cursorId) {
      const i = ids.indexOf(cursorId);
      if (i >= 0) setCursor(i);
    }
    prevTop.current = ids[0];
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (cursor >= lines.length && lines.length > 0) setCursor(lines.length - 1);
  }, [cursor, lines.length]);

  const ROW_H = stacked ? ROW_H_STACKED : ROW_H_WIDE;
  const v = useVirtualList({ count: lines.length, rowHeight: ROW_H, scroller: grid, threshold: wrap ? Number.POSITIVE_INFINITY : 150, overscan: 12 });

  const reveal = (i: number) => {
    const el = grid.current;
    if (!el) return;
    if (v.virtual) {
      const head = stacked ? 0 : HEAD_H;
      const top = head + i * ROW_H;
      if (top - head < el.scrollTop) el.scrollTop = top - head;
      else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
    } else document.getElementById(`${id}-${i}`)?.scrollIntoView?.({ block: "nearest" });
  };

  useImperativeHandle(ref, () => ({
    focus: () => grid.current?.focus(),
    toTop: () => {
      if (grid.current) grid.current.scrollTop = 0;
      setCursor(0);
    },
  }));

  const move = (i: number) => {
    const n = Math.min(lines.length - 1, Math.max(0, i));
    setCursor(n);
    reveal(n);
    if (openId && lines[n]) onOpen(lines[n]!);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const page = Math.max(1, Math.floor((grid.current?.clientHeight ?? 400) / ROW_H) - 1);
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(cursor + 1),
      j: () => move(cursor + 1),
      ArrowUp: () => move(cursor - 1),
      k: () => move(cursor - 1),
      PageDown: () => move(cursor + page),
      PageUp: () => move(cursor - page),
      Home: () => move(0),
      End: () => move(lines.length - 1),
      Enter: () => lines[cursor] && onOpen(lines[cursor]!),
      " ": () => lines[cursor] && onOpen(lines[cursor]!),
      Escape: () => openId && onOpen(null),
    };
    const run = keys[e.key];
    if (run && e.target === grid.current) {
      e.preventDefault();
      run();
    }
  };

  const onScroll = () => {
    const el = grid.current;
    if (!el) return;
    onTop(el.scrollTop < 8);
    if (hasMore && !loadingMore && el.scrollHeight - el.scrollTop - el.clientHeight < 12 * ROW_H) onLoadOlder();
  };

  const cols = (["time", "level", "source"] as const).filter((c) => !hidden.includes(c));
  const template = stacked ? `${cols.map((c) => (c === "source" ? "minmax(0,1fr)" : "auto")).join(" ")}` || "1fr" : [...cols.map((c) => WIDTH[c]), WIDTH.message].join(" ");
  const headers: Record<Column | "message", string> = { time: t("colTime"), level: t("colLevel"), source: t("colSource"), message: t("colMessage") };
  const rendered = lines.slice(v.start, v.end);
  const after = v.virtual ? v.totalHeight - v.offset - rendered.length * ROW_H : 0;

  return (
    <div
      ref={grid}
      role="grid"
      aria-label={t("linesTitle")}
      aria-rowcount={lines.length + 1}
      aria-colcount={cols.length + 1}
      aria-activedescendant={lines.length && cursor < lines.length ? `${id}-${cursor}` : undefined}
      aria-readonly
      tabIndex={0}
      onKeyDown={onKeyDown}
      onScroll={onScroll}
      className="group/grid relative min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <div role="rowgroup" className={clsx("sticky top-0 z-10 border-b border-line bg-surface-2", stacked ? "sr-only" : "min-w-max sm:min-w-0")}>
        <div role="row" aria-rowindex={1} className="grid items-center text-xs font-semibold uppercase tracking-wide text-fg-muted" style={{ gridTemplateColumns: template, height: HEAD_H }}>
          {[...cols, "message" as const].map((c) => (
            <div key={c} role="columnheader" className="truncate border-s-2 border-transparent px-2 first:ps-3">
              {headers[c]}
            </div>
          ))}
        </div>
      </div>
      <div role="rowgroup" className={stacked ? undefined : "min-w-max sm:min-w-0"} style={v.virtual ? { paddingTop: v.offset, paddingBottom: after } : undefined}>
        {rendered.map((l, k) => {
          const i = v.start + k;
          const active = i === cursor;
          const open = ids[i] === openId;
          return (
            <div
              key={`${ids[i]}|${i}`}
              id={`${id}-${i}`}
              role="row"
              aria-rowindex={i + 2}
              aria-selected={open}
              onClick={() => {
                setCursor(i);
                onOpen(open ? null : l);
                grid.current?.focus({ preventScroll: true });
              }}
              style={{ gridTemplateColumns: template, ...(wrap ? { minHeight: ROW_H } : { height: ROW_H }) }}
              className={clsx(
                "grid cursor-pointer border-b border-s-2 border-b-line/40 font-mono text-xs",
                stacked ? "content-center leading-5" : "scroll-mt-7 leading-6",
                ROW_TONE[l.level] ?? "border-s-transparent",
                open ? "!bg-accent-soft" : "hover:bg-surface-2",
                active && "group-focus/grid:outline group-focus/grid:outline-1 group-focus/grid:-outline-offset-1 group-focus/grid:outline-accent",
              )}
            >
              {cols.includes("time") && (
                <div role="gridcell" className="whitespace-nowrap px-2 ps-3 tabular-nums text-fg-muted">
                  <time dateTime={l.time}>{rowTime(l.time, withDate)}</time>
                </div>
              )}
              {cols.includes("level") && (
                <div role="gridcell" className={clsx("flex items-center gap-1.5 overflow-hidden whitespace-nowrap px-2 font-sans", l.level === "error" ? "font-semibold text-bad" : l.level === "warn" ? "font-semibold text-warn" : "text-fg-muted")}>
                  <SeriesGlyph by="level" k={l.level} size={10} />
                  {levelLabel(t, l.level)}
                </div>
              )}
              {cols.includes("source") && (
                <div role="gridcell" className="truncate px-2 text-fg-muted">
                  {showStation && l.station && <span className="me-1.5 font-semibold text-fg">{l.station}</span>}
                  {l.service}
                </div>
              )}
              <div role="gridcell" className={clsx("min-w-0 px-2 text-fg", stacked && "col-span-full ps-3", wrap ? "whitespace-pre-wrap break-words py-0.5 leading-5" : "truncate")}>
                <Highlight text={l.message || l.raw} q={q} />
                {fieldsText(l) && <span className="ms-3 text-fg-muted">{fieldsText(l)}</span>}
              </div>
            </div>
          );
        })}
        <div role="row" aria-rowindex={lines.length + 2} className="flex min-h-10 items-center gap-[var(--d-gap-s)] px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-fg-muted">
          <div role="gridcell" className="flex items-center gap-[var(--d-gap-s)]">
            {hasMore ? (
              <Button size="sm" variant="ghost" loading={loadingMore} onClick={onLoadOlder}>
                {t("loadOlder")}
              </Button>
            ) : (
              <span>{t("linesEnd")}</span>
            )}
            {footer}
          </div>
        </div>
      </div>
    </div>
  );
});
