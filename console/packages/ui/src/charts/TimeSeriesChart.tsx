import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { ChevronLeft, ChevronRight, Maximize2, Table2, LineChart as ChartIcon, ZoomIn, ZoomOut } from "lucide-react";
import { displayZone, format, formatDateTime, formatNumber, intlTag, useDisplayZone, zoneName } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { FigureButton } from "../figure/FigureButton";
import { Button } from "../primitives";
import { useThemeTick } from "../theme";
import { decimateMinMax, pointBudget, summarise, toAligned, type ChartSeries } from "./timeseries";

export type { ChartSeries } from "./timeseries";
export type TimeRange = { start: number; end: number };

/**
 * Canvas time-series chart for large series, on uPlot. Never more points than pixels: the caller
 * fetches about pointBudget(width) points (onBudgetChange) and refetches on zoom (onRangeChange); denser data is
 * min/max decimated here and drawn as an envelope so peaks survive. Gaps break the line, never interpolated.
 *
 * Accessibility: an accessible name, a text summary, a slider-pattern keyboard cursor, and "View as table".
 */
export function TimeSeriesChart({
  label,
  unit,
  data,
  range,
  onRangeChange,
  onBudgetChange,
  loading,
  height = 280,
  formatValue,
}: {
  label: string;
  unit?: string;
  data: ChartSeries | null;
  range: TimeRange;
  onRangeChange?: (r: TimeRange) => void;
  onBudgetChange?: (points: number) => void;
  loading?: boolean;
  height?: number;
  formatValue?: (v: number) => string;
}) {
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [width, setWidth] = useState(0);
  const [asTable, setAsTable] = useState(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const onRangeRef = useRef(onRangeChange);
  onRangeRef.current = onRangeChange;

  const fmtValue = formatValue ?? ((v: number) => formatNumber(v, { maximumFractionDigits: 3 }) + (unit ? ` ${unit}` : ""));
  const zone = useDisplayZone();
  const fmtTime = (s: number) => formatDateTime(s * 1000, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: zone });

  // The data as drawn: reduced to the pixel budget if the caller sent more.
  const budget = pointBudget(width || 800);
  const drawn = useMemo(() => (data ? decimateMinMax(data, budget) : null), [data, budget]);
  const aligned = useMemo(() => (drawn ? toAligned(drawn) : null), [drawn]);
  const summary = useMemo(() => summarise(drawn), [drawn]);
  const alignedRef = useRef(aligned);
  alignedRef.current = aligned;

  // Width → point budget, so the caller requests the right level of detail.
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [asTable]);
  useEffect(() => {
    if (width > 0) onBudgetChange?.(pointBudget(width));
  }, [width, onBudgetChange]);

  const themeTick = useThemeTick();
  // Create the plot once per shape (envelope or line) and size; data updates go through setData.
  const envelope = drawn?.decimated ?? false;
  useEffect(() => {
    const el = host.current;
    if (!el || asTable || width === 0) return;
    const css = getComputedStyle(document.documentElement);
    const token = (n: string, fallback: string) => css.getPropertyValue(n).trim() || fallback;
    const accent = token("--c-accent", "#0b5cad");
    const muted = token("--c-fg-muted", "#555e6b");
    const grid = token("--c-line", "#dde1e7");
    const axis = { stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 }, font: "12px Inter Variable, system-ui, sans-serif" };
    const series: uPlot.Series[] = envelope
      ? [{}, { label: format(uiMessages, "tableMin"), stroke: accent, width: 1 }, { label: format(uiMessages, "tableMax"), stroke: accent, width: 1 }]
      : [{}, { label: format(uiMessages, "tableValue"), stroke: accent, width: 1.5 }];
    let opts: uPlot.Options = {
      width,
      height,
      series,
      bands: envelope ? [{ series: [2, 1], fill: accent + "33" }] : undefined,
      legend: { show: false },
      cursor: { drag: { x: true, y: false, setScale: false }, points: { show: false } },
      select: { show: true, left: 0, top: 0, width: 0, height: 0 },
      scales: { x: { time: true, auto: false, range: () => [rangeRef.current.start, rangeRef.current.end] } },
      axes: [{ ...axis, values: (_u, ticks) => ticks.map((t) => formatDateTime(t * 1000, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone: zone })) }, {
          ...axis,
          size: 64,
          // Counts reach millions: a compact form ("1M", "-500K") fits the axis ("1m" in en-GB reads as milli).
          values: (_u: uPlot, ticks: number[]) => {
            const tag = intlTag();
            const compact = new Intl.NumberFormat(tag === "en-GB" ? "en-US" : tag, { notation: "compact", maximumFractionDigits: 1 });
            return ticks.map((v) => (Math.abs(v) >= 10_000 ? compact.format(v) : formatNumber(v, { maximumFractionDigits: 3 })));
          },
        }],
      hooks: {
        setSelect: [
          (u) => {
            if (u.select.width < 4) return;
            const start = u.posToVal(u.select.left, "x");
            const end = u.posToVal(u.select.left + u.select.width, "x");
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            if (end > start) onRangeRef.current?.({ start, end });
          },
        ],
      },
    };
    // Respect reduced motion: uPlot draws without animation already; keep the cursor point static.
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) opts = { ...opts, cursor: { ...opts.cursor, points: { show: false } } };
    // uPlot is loaded on first use, so pages without a chart never download it.
    let u: uPlot | null = null;
    let cancelled = false;
    import("uplot")
      .then(({ default: UPlot }) => {
        if (cancelled) return;
        try {
          u = new UPlot({ ...opts, tzDate: (ts) => UPlot.tzDate(new Date(ts * 1000), zone) }, (alignedRef.current ?? [[]]) as uPlot.AlignedData, el);
          u.setScale("x", { min: rangeRef.current.start, max: rangeRef.current.end });
        } catch {
          // No 2D canvas (for example in a test DOM). The summary and the table still work.
          u = null;
        }
        plot.current = u;
      })
      .catch(() => {
        plot.current = null;
      });
    return () => {
      cancelled = true;
      u?.destroy();
      plot.current = null;
    };
    // Recreate only when the shape or size changes; data and range are pushed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, envelope, asTable, themeTick, zone]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    u.setData((aligned ?? [[]]) as uPlot.AlignedData, false);
    u.setScale("x", { min: range.start, max: range.end });
  }, [aligned, range.start, range.end]);

  // Keyboard cursor (slider pattern): one point per arrow, a tenth per Page key, Home/End.
  const n = drawn?.t.length ?? 0;
  const moveCursor = (i: number) => {
    if (n === 0) return;
    const k = Math.max(0, Math.min(n - 1, i));
    setCursor(k);
    const u = plot.current;
    if (u && drawn) u.setCursor({ left: u.valToPos(drawn.t[k]!, "x"), top: 10 });
  };
  const onCursorKey = (e: KeyboardEvent) => {
    const cur = cursor ?? n - 1;
    const step = Math.max(1, Math.round(n / 10));
    const map: Record<string, number> = { ArrowRight: cur + 1, ArrowUp: cur + 1, ArrowLeft: cur - 1, ArrowDown: cur - 1, PageUp: cur + step, PageDown: cur - step, Home: 0, End: n - 1 };
    if (e.key in map) {
      e.preventDefault();
      moveCursor(map[e.key]!);
    }
  };
  const cursorText =
    cursor !== null && drawn && cursor < n
      ? drawn.decimated
        ? format(uiMessages, "chartCursorEnvelope", { time: fmtTime(drawn.t[cursor]!), min: fmtValue(drawn.min[cursor]!), max: fmtValue(drawn.max[cursor]!) })
        : format(uiMessages, "chartCursorValue", { time: fmtTime(drawn.t[cursor]!), value: fmtValue(drawn.min[cursor]!) })
      : "";

  const summaryText = summary
    ? format(uiMessages, "chartSummary", { count: summary.count, start: fmtTime(summary.start), end: fmtTime(summary.end), min: fmtValue(summary.min), max: fmtValue(summary.max), latest: fmtValue(summary.latest), decimated: String(drawn?.decimated ?? false) })
    : format(uiMessages, "chartEmpty");

  const span = range.end - range.start;
  const zoom = (factor: number) => {
    const mid = (range.start + range.end) / 2;
    onRangeChange?.({ start: mid - (span * factor) / 2, end: mid + (span * factor) / 2 });
  };
  const pan = (fraction: number) => onRangeChange?.({ start: range.start + span * fraction, end: range.end + span * fraction });

  return (
    <figure data-figure-root aria-labelledby={`${id}-label`} aria-describedby={`${id}-summary`} className="m-0">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <span id={`${id}-label`} className="text-sm font-medium text-fg">
          {label}
        </span>
        <span role="toolbar" data-figure-actions aria-label={format(uiMessages, "chartControls")} className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
          {onRangeChange && (
            <>
              <Button size="sm" variant="ghost" aria-label={format(uiMessages, "panEarlier")} onClick={() => pan(-0.5)}>
                <ChevronLeft aria-hidden className="size-4" />
              </Button>
              <Button size="sm" variant="ghost" aria-label={format(uiMessages, "zoomIn")} onClick={() => zoom(0.5)}>
                <ZoomIn aria-hidden className="size-4" />
              </Button>
              <Button size="sm" variant="ghost" aria-label={format(uiMessages, "zoomOut")} onClick={() => zoom(2)}>
                <ZoomOut aria-hidden className="size-4" />
              </Button>
              <Button size="sm" variant="ghost" aria-label={format(uiMessages, "panLater")} onClick={() => pan(0.5)}>
                <ChevronRight aria-hidden className="size-4" />
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
            {asTable ? <ChartIcon aria-hidden className="size-4" /> : <Table2 aria-hidden className="size-4" />}
            {asTable ? format(uiMessages, "viewChart") : format(uiMessages, "viewTable")}
          </Button>
          <FigureButton title={label} />
        </span>
      </figcaption>

      <p id={`${id}-summary`} className="pb-2 text-xs text-fg-muted" aria-live="polite">
        {loading ? format(uiMessages, "chartLoading") : summaryText}
      </p>

      {asTable ? (
        <ChartTable series={drawn} fmtTime={fmtTime} fmtValue={fmtValue} />
      ) : (
        <>
          <div ref={host} data-zoomable role="img" aria-label={`${label}. ${summaryText}`} style={{ height }} className="w-full" />
          <div data-figure-skip className="mt-2 flex flex-wrap items-center gap-3">
            <div
              role="slider"
              tabIndex={n > 0 ? 0 : -1}
              aria-label={format(uiMessages, "chartCursor")}
              aria-valuemin={0}
              aria-valuemax={Math.max(0, n - 1)}
              aria-valuenow={cursor ?? Math.max(0, n - 1)}
              aria-valuetext={cursorText || summaryText}
              aria-describedby={`${id}-help`}
              onKeyDown={onCursorKey}
              onFocus={() => cursor === null && moveCursor(n - 1)}
              className="min-w-0 flex-1 rounded-md border border-line px-3 py-1.5 font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              {cursorText || "—"}
            </div>
            {onRangeChange && data && (
              <Button size="sm" variant="ghost" onClick={() => onRangeChange({ start: data.t[0] ?? range.start, end: data.t[data.t.length - 1] ?? range.end })}>
                <Maximize2 aria-hidden className="size-4" />
                {format(uiMessages, "resetZoom")}
              </Button>
            )}
          </div>
          <p id={`${id}-help`} data-figure-skip className="mt-1 text-xs text-fg-muted">
            {format(uiMessages, "chartHelp")}
          </p>
        </>
      )}
    </figure>
  );
}

const TABLE_LIMIT = 1000;

function ChartTable({ series, fmtTime, fmtValue }: { series: ChartSeries | null; fmtTime: (s: number) => string; fmtValue: (v: number) => string }) {
  if (!series || series.t.length === 0) return <p className="text-sm text-fg-muted">{format(uiMessages, "chartEmpty")}</p>;
  const shown = Math.min(series.t.length, TABLE_LIMIT);
  const rows = [];
  for (let i = 0; i < shown; i++) rows.push(i);
  return (
    <div className="max-h-96 overflow-auto rounded-md border border-line">
      <table className="w-full border-collapse text-sm">
        <thead className="sticky top-0 bg-surface">
          <tr>
            <th scope="col" className="border-b border-line px-3 py-2 text-start text-xs font-semibold text-fg-muted">{format(uiMessages, "tableTime", { zone: zoneName(displayZone()) })}</th>
            {series.decimated ? (
              <>
                <th scope="col" className="border-b border-line px-3 py-2 text-end text-xs font-semibold text-fg-muted">{format(uiMessages, "tableMin")}</th>
                <th scope="col" className="border-b border-line px-3 py-2 text-end text-xs font-semibold text-fg-muted">{format(uiMessages, "tableMax")}</th>
              </>
            ) : (
              <th scope="col" className="border-b border-line px-3 py-2 text-end text-xs font-semibold text-fg-muted">{format(uiMessages, "tableValue")}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i}>
              <td className="border-b border-line px-3 py-1.5 font-mono text-xs">{fmtTime(series.t[i]!)}</td>
              <td className="border-b border-line px-3 py-1.5 text-end font-mono text-xs tabular-nums">{fmtValue(series.min[i]!)}</td>
              {series.decimated && <td className="border-b border-line px-3 py-1.5 text-end font-mono text-xs tabular-nums">{fmtValue(series.max[i]!)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {series.t.length > TABLE_LIMIT && <p className="px-3 py-2 text-xs text-fg-muted">{format(uiMessages, "tableTruncated", { shown, total: series.t.length })}</p>}
    </div>
  );
}
