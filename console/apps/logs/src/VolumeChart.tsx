import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clsx } from "clsx";
import { formatNumber } from "@openkaldera/app-sdk";
import { SeriesGlyph, seriesColor } from "./glyphs";
import type { ChartData } from "./model";
import { shortTime, useLogsT, type T } from "./text";

type LogVolumeBy = "level" | "service";

export function bucketText(t: T, c: ChartData, i: number, labelOf: (key: string) => string): string {
  const b = c.buckets[i];
  if (!b) return "";
  const time = `${shortTime(b.start, c.end - c.start > 86400_000)}–${shortTime(b.end, false)}`;
  const parts = c.keys.map((k, j) => ({ k, n: b.counts[j] ?? 0 })).filter((p) => p.n > 0);
  if (parts.length === 0) return t("bucketEmpty", { time });
  return t("bucketText", { time, parts: parts.map((p) => t("bucketPart", { label: labelOf(p.k), count: formatNumber(p.n) })).join(", ") });
}

/**
 * Stacked bars of log lines per time bucket. Clicking a bar, or dragging across bars, picks that time; from the
 * keyboard the bars are one slider, and Enter picks the focused bar.
 */
export function VolumeChart({
  chart,
  by,
  label,
  labelOf,
  onPick,
  height = 96,
}: {
  chart: ChartData;
  by: LogVolumeBy;
  label: string;
  labelOf: (key: string) => string;
  onPick: (from: number, to: number) => void;
  height?: number;
}) {
  const t = useLogsT();
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const n = chart.buckets.length;
  const max = Math.max(1, chart.max);
  const withDate = chart.end - chart.start > 86400_000;

  const indexAt = (clientX: number) => {
    const r = plot.current?.getBoundingClientRect();
    if (!r || r.width === 0) return 0;
    return Math.min(n - 1, Math.max(0, Math.floor(((clientX - r.left) / r.width) * n)));
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const i = indexAt(e.clientX);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ from: i, to: i });
  };
  const onPointerMove = (e: PointerEvent) => {
    const i = indexAt(e.clientX);
    setCursor(i);
    if (drag) setDrag({ ...drag, to: i });
  };
  const onPointerUp = () => {
    if (drag) onPick(drag.from, drag.to);
    setDrag(null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = cursor ?? n - 1;
    const go = (i: number) => {
      e.preventDefault();
      setCursor(Math.min(n - 1, Math.max(0, i)));
    };
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") go(at - 1);
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") go(at + 1);
    else if (e.key === "PageDown") go(at - 10);
    else if (e.key === "PageUp") go(at + 10);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(n - 1);
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPick(at, at);
    }
  };

  const shown = cursor ?? (drag ? drag.to : null);
  const valueText = n > 0 ? bucketText(t, chart, shown ?? n - 1, labelOf) : t("bucketEmpty", { time: "" });
  const lo = drag ? Math.min(drag.from, drag.to) : -1;
  const hi = drag ? Math.max(drag.from, drag.to) : -1;
  const ticks = n > 4 ? [0, 1, 2, 3, 4].map((k) => Math.round((k * (n - 1)) / 4)) : n > 1 ? [0, n - 1] : [0];

  return (
    <figure className="m-0">
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute start-1 top-0 z-10 rounded bg-surface/80 px-1 text-xs tabular-nums text-fg-subtle">
          {formatNumber(chart.max)}
        </span>
        <p
          aria-hidden
          className={clsx("pointer-events-none absolute end-0 top-0 z-10 max-w-[80%] truncate rounded bg-surface/90 px-1.5 text-end text-xs text-fg shadow-xs", shown === null && "invisible")}
        >
          {shown !== null ? bucketText(t, chart, shown, labelOf) : "\u00a0"}
        </p>
        <div
          ref={plot}
          role="slider"
          tabIndex={n > 0 ? 0 : -1}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, n - 1)}
          aria-valuenow={shown ?? Math.max(0, n - 1)}
          aria-valuetext={valueText}
          aria-describedby={`${id}-help`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
          onPointerLeave={() => !drag && setCursor(null)}
          onBlur={() => setCursor(null)}
          style={{ height }}
          className="flex cursor-crosshair touch-pan-y select-none items-end gap-px border-b border-line focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        >
          {chart.buckets.map((b, i) => (
            <div key={b.start} className={clsx("flex h-full min-w-0 flex-1 flex-col-reverse rounded-t-sm", (i === shown || (i >= lo && i <= hi)) && "bg-accent-soft")}>
              {b.counts.map((c, k) =>
                c > 0 ? <div key={chart.keys[k]} style={{ height: `${(100 * c) / max}%`, minHeight: 1, background: seriesColor(by, chart.keys[k]!, k) }} /> : null,
              )}
            </div>
          ))}
        </div>
        <div aria-hidden className="relative mt-0.5 h-4 text-xs text-fg-muted">
          {ticks.map((i) => {
            const b = chart.buckets[i];
            if (!b) return null;
            const pos = n > 1 ? (100 * i) / (n - 1) : 0;
            return (
              <span key={i} className={clsx("absolute whitespace-nowrap tabular-nums", i === 0 ? "start-0" : i === n - 1 ? "end-0" : "-translate-x-1/2")} style={i !== 0 && i !== n - 1 ? { left: `${pos}%` } : undefined}>
                {shortTime(b.start, withDate)}
              </span>
            );
          })}
        </div>
        <p id={`${id}-help`} hidden>
          {t("chartHelp")}
        </p>
      </div>
    </figure>
  );
}

export function VolumeLegend({ chart, by, labelOf }: { chart: ChartData; by: LogVolumeBy; labelOf: (key: string) => string }) {
  const t = useLogsT();
  const totals = chart.keys.map((_, j) => chart.buckets.reduce((s, b) => s + (b.counts[j] ?? 0), 0));
  return (
    <ul aria-label={by === "level" ? t("legendLevels") : t("legendServices")} className="flex min-w-0 items-center gap-x-[var(--d-gap-s)] overflow-hidden whitespace-nowrap text-xs text-fg-muted">
      {chart.keys.map((k, j) => (
        <li key={k} className="inline-flex items-center gap-1">
          <SeriesGlyph by={by} k={k} index={j} size={10} />
          <span className="max-w-32 truncate text-fg">{labelOf(k)}</span>
          <span className="tabular-nums">{formatNumber(totals[j] ?? 0)}</span>
        </li>
      ))}
    </ul>
  );
}
