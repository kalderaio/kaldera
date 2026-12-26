import { useEffect, useId, useMemo, useRef } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import { compactNumber, fmtTime, PLOT_LEFT, PLOT_RIGHT, tickText, token, useThemeTick, useWidth } from "./chartKit";
import { rsamMessages } from "./messages";
import { timeTicks, type Trend } from "./spectral";

export const SYNC_KEY = "rsam-spectral";
const CAPTION_H = 20;
const MARK_H = 6;
const NONE: number[] = [];

/**
 * One derived stream as a line on the shared time axis, with its min–max envelope when the server decimated, and
 * an optional rolling median. Gaps break the line. Dragging across it zooms every chart on the page.
 */
export function TrendChart({
  label,
  trend,
  median,
  medianLabel,
  start,
  end,
  onRangeChange,
  height: total = 160,
  digits = 2,
  clipped = NONE,
}: {
  label: string;
  trend: Trend;
  median: (number | null)[] | null;
  medianLabel?: string;
  start: number;
  end: number;
  onRangeChange?: (r: { start: number; end: number }) => void;
  /** The whole figure: its one-line summary and the plot. */
  height?: number;
  digits?: number;
  /** Starts (s) of the minutes whose input was clipped, so their value is too low. */
  clipped?: number[];
}) {
  const t = useT(rsamMessages);
  const id = useId();
  const height = Math.max(80, total - CAPTION_H);
  const [host, width] = useWidth<HTMLDivElement>();
  const theme = useThemeTick();
  const zone = useDisplayZone();
  const plot = useRef<uPlot | null>(null);
  const rangeRef = useRef({ start, end });
  rangeRef.current = { start, end };
  const onRangeRef = useRef(onRangeChange);
  onRangeRef.current = onRangeChange;

  const data = useMemo(() => [trend.t, trend.lo, trend.hi, trend.v, median ?? trend.t.map(() => null)] as uPlot.AlignedData, [trend, median]);
  const dataRef = useRef(data);
  dataRef.current = data;
  const withMedian = median !== null;
  const clippedRef = useRef(clipped);
  clippedRef.current = clipped;

  useEffect(() => {
    const el = host.current;
    if (!el || width === 0) return;
    const accent = token("--c-accent", "#3b5bdb");
    const strong = token("--c-fg", "#121735");
    const muted = token("--c-fg-muted", "#4f5772");
    const grid = token("--c-line", "#dfe3ee");
    const warn = token("--c-warn", "#b45309");
    const axis = { stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 }, font: "12px Inter Variable, system-ui, sans-serif" };
    const opts: uPlot.Options = {
      width,
      height,
      padding: [8, PLOT_RIGHT, 0, 0],
      legend: { show: false },
      cursor: { sync: { key: SYNC_KEY }, drag: { x: true, y: false, setScale: false }, points: { show: false } },
      select: { show: true, left: 0, top: 0, width: 0, height: 0 },
      scales: { x: { time: true, auto: false, range: () => [rangeRef.current.start, rangeRef.current.end] } },
      series: [
        {},
        { stroke: "transparent", points: { show: false } },
        { stroke: "transparent", points: { show: false } },
        { stroke: accent, width: withMedian ? 1 : 1.5, alpha: withMedian ? 0.55 : 1, points: { show: false } },
        { stroke: strong, width: 2, points: { show: false }, show: withMedian },
      ],
      bands: [{ series: [2, 1], fill: accent + "26" }],
      axes: [
        {
          ...axis,
          size: 28,
          splits: () => timeTicks(rangeRef.current.start, rangeRef.current.end, Math.max(2, Math.floor((width - PLOT_LEFT - PLOT_RIGHT) / 110))).ticks,
          values: (_u, ticks) => {
            const { step } = timeTicks(rangeRef.current.start, rangeRef.current.end, Math.max(2, Math.floor((width - PLOT_LEFT - PLOT_RIGHT) / 110)));
            return ticks.map((x) => tickText(x, step, rangeRef.current.end - rangeRef.current.start));
          },
        },
        {
          ...axis,
          size: PLOT_LEFT,
          space: 22,
          values: (_u: uPlot, ticks: number[]) => ticks.map((v) => (Math.abs(v) >= 10_000 ? compactNumber(v) : formatNumber(v, { maximumFractionDigits: 3 }))),
        },
      ],
      hooks: {
        draw: [
          (u) => {
            const { left, top, width: w, height: h } = u.bbox;
            const px = devicePixelRatio || 1;
            u.ctx.save();
            u.ctx.fillStyle = warn;
            for (const at of clippedRef.current) {
              const a = Math.max(left, u.valToPos(at, "x", true));
              const b = Math.min(left + w, u.valToPos(at + 60, "x", true));
              if (b < left || a > left + w) continue;
              const wide = Math.max(px, b - a);
              u.ctx.fillRect(a, top, wide, MARK_H * px);
              u.ctx.globalAlpha = 0.12;
              u.ctx.fillRect(a, top, wide, h);
              u.ctx.globalAlpha = 1;
            }
            u.ctx.restore();
          },
        ],
        setSelect: [
          (u) => {
            if (u.select.width < 4) return;
            const a = u.posToVal(u.select.left, "x");
            const b = u.posToVal(u.select.left + u.select.width, "x");
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            if (b > a) onRangeRef.current?.({ start: a, end: b });
          },
        ],
      },
    };
    let u: uPlot | null = null;
    let cancelled = false;
    import("uplot")
      .then(({ default: UPlot }) => {
        if (cancelled) return;
        try {
          u = new UPlot(opts, dataRef.current, el);
        } catch {
          u = null; // no 2D canvas (a test DOM); the text summary still works
        }
        plot.current = u;
      })
      .catch(() => (plot.current = null));
    return () => {
      cancelled = true;
      u?.destroy();
      plot.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, withMedian, theme, zone]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    u.setData(data, false);
    u.setScale("x", { min: start, max: end });
  }, [data, start, end, clipped]);

  const summary = useMemo(() => {
    const vals = trend.v.filter((x): x is number => x != null);
    if (vals.length === 0) return t("trendEmpty");
    const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: digits });
    let last = trend.v.length - 1;
    while (last > 0 && trend.v[last] == null) last--;
    const text = t("trendSummary", { min: fmt(Math.min(...vals)), max: fmt(Math.max(...vals)), latest: fmt(trend.v[last]!), time: fmtTime(trend.t[last]!) });
    return clipped.length ? `${text} ${t("clippedMinutes", { n: clipped.length })}` : text;
  }, [trend, digits, clipped, t, zone]);

  return (
    <figure aria-labelledby={`${id}-label`} className="m-0">
      <figcaption className="flex h-5 items-center justify-between gap-x-[var(--d-gap)] overflow-hidden whitespace-nowrap text-xs text-fg-muted">
        <span id={`${id}-label`} className="sr-only">
          {label}
        </span>
        <span className="min-w-0 truncate">{summary}</span>
        <span className="flex shrink-0 items-center gap-[var(--d-gap-s)]">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-0.5 w-4 bg-accent" />
            {t("legendValue")}
          </span>
          {clipped.length > 0 && (
            <span className="inline-flex items-center gap-1.5" title={t("clippedHint")}>
              <span aria-hidden className="inline-block h-1.5 w-2 bg-warn" />
              {t("legendClipped")}
            </span>
          )}
          {withMedian && medianLabel && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-0.5 w-4 bg-fg" />
              {medianLabel}
            </span>
          )}
        </span>
      </figcaption>
      <div ref={host} data-zoomable role="img" aria-label={`${label}. ${summary}`} style={{ height }} className="w-full" />
    </figure>
  );
}
