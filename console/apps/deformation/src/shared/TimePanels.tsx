/**
 * Stacked time-series panels on one time axis (N/E/U, or any set of measures): points with error bars, a fitted
 * line, outlier rings and event marks through every panel. Drag across a panel to zoom the shared window; the
 * keyboard moves a cursor epoch by epoch (arrow keys), zooms around it (+ and −) and the values are read out.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatDateTime, formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import { Button, Table, Td, Th } from "@openkaldera/ui";
import { extent, timeTicks, valueTicks } from "../model/ticks";
import { thin } from "./downsample";
import { deformationMessages } from "../messages";

export type PanelSeries = {
  id: string;
  label: string;
  color: string;
  t: number[];
  y: number[];
  sigma?: number[];
  outlier?: boolean[];
  /** Epochs that may still change (rapid products): drawn hollow. */
  provisional?: boolean[];
  fitted?: number[];
  /** Points (daily solutions) or a line (a model, a continuous record). */
  style?: "points" | "line";
};
export type Panel = { id: string; label: string; unit: string; series: PanelSeries[] };
export type TimeMark = { id: string; at: number; label: string; step: boolean };

const M = { l: 58, r: 14, t: 8, gap: 10, axis: 26 };
const DAY = 86_400_000;

function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const r = e[0]?.contentRect;
      if (r && r.width > 0) setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

const wide = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1024px)").matches;

const shortDay = (t: number) => formatDateTime(t, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const withTime = (t: number) => formatDateTime(t, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export function TimePanels({
  title,
  figureId,
  panels,
  marks = [],
  start,
  end,
  onZoom,
  panelHeight = 150,
  showSigma = true,
  showOutliers = true,
  digits = 1,
  fill = false,
}: {
  title: string;
  figureId?: string;
  panels: Panel[];
  marks?: TimeMark[];
  start: number;
  end: number;
  onZoom?: (from: number, to: number) => void;
  panelHeight?: number;
  showSigma?: boolean;
  showOutliers?: boolean;
  digits?: number;
  /** Share the container's height between the panels (on large screens), for full-viewport workspaces. */
  fill?: boolean;
}) {
  const t = useT(deformationMessages);
  const helpId = useId();
  // Sub-daily records (live channels) show times, daily products show days.
  const fine = end - start <= 2 * DAY;
  const when = fine ? withTime : shortDay;
  const [ref, { w: width }] = useSize();
  const [box, { h: boxH }] = useSize();
  const [cursor, setCursor] = useState<number | null>(null);
  const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
  const [table, setTable] = useState(false);
  const drag = useRef<number | null>(null);

  const fitted = fill && boxH > 0 && wide() ? Math.floor((boxH - M.t - M.axis - (panels.length - 1) * M.gap) / panels.length) : 0;
  const ph = fitted >= 90 ? fitted : width < 560 ? Math.round(panelHeight * 0.8) : panelHeight;
  const height = M.t + panels.length * ph + (panels.length - 1) * M.gap + M.axis;
  const inner = Math.max(40, width - M.l - M.r);
  const x = (tm: number) => M.l + ((tm - start) / Math.max(1, end - start)) * inner;
  const tAt = (px: number) => start + ((px - M.l) / inner) * (end - start);
  const top = (i: number) => M.t + i * (ph + M.gap);

  const scales = useMemo(
    () =>
      panels.map((p) => {
        const vals: number[] = [];
        for (const s of p.series)
          s.t.forEach((tm, i) => {
            if (tm < start || tm > end || (s.outlier?.[i] && !showOutliers)) return;
            vals.push(s.y[i]!);
            if (s.fitted) vals.push(s.fitted[i]!);
          });
        const [lo, hi] = extent(vals, 2);
        return { lo, hi, ticks: valueTicks(lo, hi, ph < 130 ? 3 : 4) };
      }),
    [panels, start, end, showOutliers, ph],
  );

  // Every epoch any series has, for the keyboard cursor and the table.
  const epochs = useMemo(() => [...new Set(panels.flatMap((p) => p.series.flatMap((s) => s.t)))].filter((tm) => tm >= start && tm <= end).sort((a, b) => a - b), [panels, start, end]);
  const nearest = (tm: number) => {
    if (!epochs.length) return null;
    let lo = 0;
    let hi = epochs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (epochs[mid]! < tm) lo = mid + 1;
      else hi = mid;
    }
    const prev = epochs[Math.max(0, lo - 1)]!;
    return Math.abs(prev - tm) < Math.abs(epochs[lo]! - tm) ? prev : epochs[lo]!;
  };
  const index = useMemo(() => new Map(panels.flatMap((p) => p.series.map((s) => [s, new Map(s.t.map((tm, i) => [tm, i]))] as const))), [panels]);

  const valueAt = (s: PanelSeries, tm: number) => {
    const i = index.get(s)?.get(tm) ?? -1;
    return i < 0 ? null : { y: s.y[i]!, sigma: s.sigma?.[i], outlier: s.outlier?.[i] ?? false, provisional: s.provisional?.[i] ?? false };
  };
  const fmt = (v: number) => formatNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: "exceptZero" });
  const cursorText = (tm: number) => {
    const parts = panels.flatMap((p) =>
      p.series.map((s) => {
        const v = valueAt(s, tm);
        return v ? `${p.label}${p.series.length > 1 ? ` ${s.label}` : ""} ${fmt(v.y)}${v.sigma !== undefined ? ` ± ${formatNumber(v.sigma, { maximumFractionDigits: digits })}` : ""} ${p.unit}` : null;
      }),
    );
    const here = marks.filter((m) => Math.abs(m.at - tm) < DAY / 2 + 1).map((m) => m.label);
    return [when(tm), ...parts.filter(Boolean), ...here].join(" · ");
  };

  const svgX = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * width;
  };
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!onZoom || e.button !== 0) return;
    const px = svgX(e);
    if (px < M.l || px > M.l + inner) return;
    drag.current = px;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const px = Math.max(M.l, Math.min(M.l + inner, svgX(e)));
    setCursor(nearest(tAt(px)));
    if (drag.current !== null) setBrush({ a: drag.current, b: px });
  };
  const onUp = () => {
    if (brush && Math.abs(brush.b - brush.a) > 6 && onZoom) {
      const a = tAt(Math.min(brush.a, brush.b));
      const b = tAt(Math.max(brush.a, brush.b));
      if (b - a >= 7 * DAY) onZoom(a, b);
    }
    drag.current = null;
    setBrush(null);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!epochs.length) return;
    const i = cursor === null ? -1 : epochs.indexOf(cursor);
    const go = (k: number) => setCursor(epochs[Math.max(0, Math.min(epochs.length - 1, k))]!);
    if (e.key === "ArrowRight") go(i < 0 ? 0 : i + (e.shiftKey ? 7 : 1));
    else if (e.key === "ArrowLeft") go(i < 0 ? epochs.length - 1 : i - (e.shiftKey ? 7 : 1));
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(epochs.length - 1);
    else if (e.key === "Escape") setCursor(null);
    else if ((e.key === "+" || e.key === "=" || e.key === "-") && onZoom) {
      const c = cursor ?? (start + end) / 2;
      const half = ((end - start) / 2) * (e.key === "-" ? 2 : 0.5);
      if (half * 2 < 14 * DAY && e.key !== "-") return;
      onZoom(Math.max(start - (end - start) * 4, c - half), Math.min(Date.now(), c + half));
    } else return;
    e.preventDefault();
  };

  const zone = useDisplayZone();
  const ticks = useMemo(() => timeTicks(start, end, width < 560 ? 3 : 7, zone), [start, end, width, zone]);
  const tickLabel = (tm: number, i: number) =>
    fine
      ? formatDateTime(tm, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      : formatDateTime(tm, end - start <= 75 * DAY ? { day: "numeric", month: "short", timeZone: "UTC" } : i === 0 || new Date(tm).getUTCMonth() === 0 ? { month: "short", year: "numeric", timeZone: "UTC" } : { month: "short", timeZone: "UTC" });

  const series = panels.flatMap((p) => p.series);
  const legend = [...new Map(series.map((s) => [s.label, s])).values()];

  // Everything but the cursor and the brush: redrawn when the data or the size changes, not on every pointer move.
  const drawing = useMemo(
    () => (
      <>
        {panels.map((p, i) => {
          const sc = scales[i]!;
          const y0 = top(i);
          const y = (v: number) => y0 + ph - ((v - sc.lo) / (sc.hi - sc.lo)) * ph;
          return (
            <g key={p.id}>
              <rect x={M.l} y={y0} width={inner} height={ph} fill="var(--c-surface)" stroke="var(--c-line)" />
              {sc.ticks.map((v) => (
                <g key={v}>
                  <line x1={M.l} x2={M.l + inner} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeDasharray={v === 0 ? undefined : "2 3"} />
                  <text x={M.l - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--c-fg-muted)" className="tabular-nums">
                    {formatNumber(v, { maximumFractionDigits: 2 })}
                  </text>
                </g>
              ))}
              <text x={M.l + 6} y={y0 + 15} fontSize={12} fontWeight={600} fill="var(--c-fg)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>
                {`${p.label} (${p.unit})`}
              </text>
              <clipPath id={`${helpId}-c${i}`}>
                <rect x={M.l} y={y0} width={inner} height={ph} />
              </clipPath>
              <g clipPath={`url(#${helpId}-c${i})`}>
                {ticks.map((tk) => (
                  <line key={tk.t} x1={x(tk.t)} x2={x(tk.t)} y1={y0} y2={y0 + ph} stroke="var(--c-line)" strokeOpacity={tk.major ? 1 : 0.6} />
                ))}
                {marks.map((m) => (
                  <line key={m.id} x1={x(m.at)} x2={x(m.at)} y1={y0} y2={y0 + ph} stroke={m.step ? "var(--c-fg)" : "var(--c-fg-subtle)"} strokeWidth={m.step ? 1.25 : 1} strokeDasharray={m.step ? "5 3" : "2 3"} />
                ))}
                {p.series.map((s) => (
                  <SeriesMarks key={s.id} s={s} x={x} y={y} start={start} end={end} pixels={inner} showSigma={showSigma} showOutliers={showOutliers} />
                ))}
              </g>
            </g>
          );
        })}
        {marks.map((m) => (
          <g key={m.id} transform={`translate(${x(m.at)} ${M.t})`}>
            {m.at >= start && m.at <= end && <path d={m.step ? "M-5,0 L5,0 L0,7 Z" : "M-4,0 L4,0 L0,6 Z"} fill={m.step ? "var(--c-fg)" : "var(--c-fg-subtle)"} />}
          </g>
        ))}
        {ticks.map((tk, i) => (
          <text key={tk.t} x={x(tk.t)} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--c-fg-muted)">
            {tickLabel(tk.t, i)}
          </text>
        ))}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panels, scales, marks, ticks, width, ph, start, end, showSigma, showOutliers, helpId, zone],
  );

  return (
    <figure className={fill ? "flex min-w-0 flex-col lg:h-full lg:min-h-0" : "min-w-0"}>
      <div ref={box} className={fill ? "min-h-0 lg:flex-1 lg:overflow-hidden" : undefined}>
      <div
        ref={ref}
        role="group"
        tabIndex={0}
        aria-label={title}
        aria-describedby={helpId}
        onKeyDown={onKey}
        onBlur={() => setCursor(null)}
        className="relative rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <svg data-figure={figureId} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="block touch-pan-y select-none font-sans" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => !drag.current && setCursor(null)}>
          {drawing}
          {panels.map((p, i) => (
            <g key={p.id}>
              {cursor !== null && <line x1={x(cursor)} x2={x(cursor)} y1={top(i)} y2={top(i) + ph} stroke="var(--c-fg)" strokeWidth={1} />}
              {brush && <rect x={Math.min(brush.a, brush.b)} y={top(i)} width={Math.abs(brush.b - brush.a)} height={ph} fill="var(--c-accent)" fillOpacity={0.12} stroke="var(--c-accent)" />}
            </g>
          ))}
        </svg>
        {cursor !== null && (
          <div className="pointer-events-none absolute top-1 z-10 max-w-[min(22rem,90%)] rounded-md border border-line bg-surface px-2 py-1 text-xs text-fg shadow-card" style={x(cursor) > width / 2 ? { right: width - x(cursor) + 8 } : { left: x(cursor) + 8 }}>
            <p className="font-medium">{when(cursor)}</p>
            {panels.map((p) =>
              p.series.map((s) => {
                const v = valueAt(s, cursor);
                if (!v) return null;
                return (
                  <p key={`${p.id}-${s.id}`} className="flex items-center gap-1.5 tabular-nums">
                    <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: s.color }} />
                    {`${p.label}${p.series.length > 1 ? ` · ${s.label}` : ""}: ${fmt(v.y)}${v.sigma !== undefined ? ` ± ${formatNumber(v.sigma, { maximumFractionDigits: digits })}` : ""} ${p.unit}`}
                    {v.outlier && <span className="text-warn">{` · ${t("outlier")}`}</span>}
                    {v.provisional && <span className="text-fg-muted">{` · ${t("rapid")}`}</span>}
                  </p>
                );
              }),
            )}
            {marks.filter((m) => Math.abs(m.at - cursor) < DAY).map((m) => (
              <p key={m.id} className="text-fg-muted">{`▼ ${m.label}`}</p>
            ))}
          </div>
        )}
      </div>
      </div>
      <p id={helpId} className="sr-only">{t(onZoom ? "chartHelpZoom" : "chartHelp")}</p>
      <p aria-live="polite" className="sr-only">{cursor !== null ? cursorText(cursor) : ""}</p>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        {legend.length > 1 &&
          legend.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        {series.some((s) => s.fitted) && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-0.5 w-4 bg-fg" />
            {t("legendFit")}
          </span>
        )}
        {series.some((s) => s.provisional?.some(Boolean)) && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-full border border-fg-muted" />
            {t("legendRapid")}
          </span>
        )}
        {showOutliers && series.some((s) => s.outlier?.some(Boolean)) && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-full border-2 border-warn" />
            {t("legendOutlier")}
          </span>
        )}
        {marks.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden>▼</span>
            {t("legendEvents")}
          </span>
        )}
        <Button size="sm" variant="link" className="ms-auto text-xs" onClick={() => setTable((v) => !v)} aria-expanded={table}>
          {t(table ? "hideTable" : "showTable")}
        </Button>
      </figcaption>
      {table && <ValuesTable panels={panels} epochs={epochs} valueAt={valueAt} fmt={fmt} when={when} compact={fill} />}
    </figure>
  );
}

function SeriesMarks({ s, x, y, start, end, pixels, showSigma, showOutliers }: { s: PanelSeries; x: (t: number) => number; y: (v: number) => number; start: number; end: number; pixels: number; showSigma: boolean; showOutliers: boolean }) {
  let pts = "";
  let hollow = "";
  let bars = "";
  let rings = "";
  let line = "";
  let fit = "";
  let prev = -Infinity;
  let prevFit = -Infinity;
  const gap = end - start <= 2 * DAY ? 60_000 : 3 * DAY;
  const visible: number[] = [];
  s.t.forEach((tm, i) => {
    if (tm >= start - 2 * DAY && tm <= end + 2 * DAY) visible.push(i);
  });
  const special = (i: number) => (s.outlier?.[i] ?? false) || (s.provisional?.[i] ?? false);
  const drawn = thin(visible, (i) => x(s.t[i]!), (i) => s.y[i]!, pixels, special);
  const dense = drawn.length > 80;
  for (const i of drawn) {
    const tm = s.t[i]!;
    // Lines break across gaps longer than a few samples (three days for daily products, a minute for 1 Hz records).
    const px = x(tm).toFixed(1);
    const v = s.y[i]!;
    const out = s.outlier?.[i] ?? false;
    if (out) {
      if (showOutliers) rings += `M${px},${y(v).toFixed(1)}m-3,0a3,3 0 1,0 6,0a3,3 0 1,0 -6,0`;
    } else if (s.style === "line") {
      line += `${tm - prev > gap ? "M" : "L"}${px},${y(v).toFixed(1)}`;
      prev = tm;
    } else {
      if (s.provisional?.[i]) hollow += `M${px},${y(v).toFixed(1)}m-2.5,0a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0`;
      else pts += `M${px},${y(v).toFixed(1)}h0`;
      const sg = s.sigma?.[i];
      if (showSigma && sg) bars += `M${px},${y(v - sg).toFixed(1)}V${y(v + sg).toFixed(1)}`;
    }
  }
  if (s.fitted) {
    const f = s.fitted;
    for (const i of thin(visible.filter((i) => Number.isFinite(f[i])), (i) => x(s.t[i]!), (i) => f[i]!, pixels)) {
      const tm = s.t[i]!;
      fit += `${tm - prevFit > 3 * DAY ? "M" : "L"}${x(tm).toFixed(1)},${y(f[i]!).toFixed(1)}`;
      prevFit = tm;
    }
  }
  return (
    <g>
      {bars && <path d={bars} stroke={s.color} strokeOpacity={dense ? 0.25 : 0.6} strokeWidth={dense ? 1 : 1.5} fill="none" />}
      {pts && <path d={pts} stroke={s.color} strokeWidth={dense ? 3.2 : 6} strokeLinecap="round" fill="none" />}
      {hollow && <path d={hollow} stroke={s.color} strokeWidth={1.25} fill="var(--c-surface)" />}
      {line && <path d={line} stroke={s.color} strokeWidth={1.75} strokeLinejoin="round" fill="none" />}
      {fit && <path d={fit} stroke="var(--c-fg)" strokeWidth={1.5} fill="none" strokeOpacity={0.85} />}
      {rings && <path d={rings} stroke="var(--c-warn)" strokeWidth={1.5} fill="none" />}
    </g>
  );
}

function ValuesTable({ panels, epochs, valueAt, fmt, when, compact }: { panels: Panel[]; epochs: number[]; valueAt: (s: PanelSeries, t: number) => { y: number; sigma?: number } | null; fmt: (v: number) => string; when: (t: number) => string; compact?: boolean }) {
  const t = useT(deformationMessages);
  const cols = panels.flatMap((p) => p.series.map((s) => ({ key: `${p.id}-${s.id}`, head: `${p.label}${p.series.length > 1 ? ` · ${s.label}` : ""} (${p.unit})`, s })));
  const rows = epochs.slice(-366).reverse();
  return (
    <div className={`mt-[var(--d-gap-s)] overflow-auto rounded-md border border-line ${compact ? "max-h-[35%] shrink-0" : "max-h-80"}`}>
      <Table label={t("showTable")}>
        <thead>
          <tr>
            <Th>{t("colDate")}</Th>
            {cols.map((c) => (
              <Th key={c.key}>{c.head}</Th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((tm) => (
            <tr key={tm}>
              <Td>{when(tm)}</Td>
              {cols.map((c) => {
                const v = valueAt(c.s, tm);
                return <Td key={c.key}><span className="tabular-nums">{v ? `${fmt(v.y)}${v.sigma !== undefined ? ` ± ${formatNumber(v.sigma, { maximumFractionDigits: 1 })}` : ""}` : "—"}</span></Td>;
              })}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
