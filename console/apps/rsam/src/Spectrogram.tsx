import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import type { SeriesColumns } from "@openkaldera/sdk";
import { compactNumber, fmtTime, PLOT_LEFT, PLOT_RIGHT, tickText, token, useThemeTick, useWidth } from "./chartKit";
import { rsamMessages } from "./messages";
import { COLOURMAP, colourCss, colourIndex, hzText, logLimits, timeTicks, toPixelColumns, type Band } from "./spectral";

export type BandData = { columns: SeriesColumns | null; step: number };

const TOP = 8;
const AXIS_H = 26;
const MIN_BAND_PX = 8;
/** The row under the plot: the colour scale and the cursor. */
const FOOT_H = 48;
const OUTLINE = "0 0 0 1px rgb(0 0 0 / 0.55)";

/**
 * SSAM as a spectrogram: one row per band (log frequency, lowest at the bottom), one column per pixel holding the
 * largest amplitude it covers, coloured by log amplitude. Uncovered columns are gaps, drawn hatched.
 */
export function Spectrogram({
  label,
  bands,
  data,
  start,
  end,
  height,
  onRangeChange,
}: {
  label: string;
  bands: Band[];
  data: BandData[];
  start: number;
  end: number;
  /** The whole figure: the plot, its time axis and the row under it. */
  height: number;
  onRangeChange?: (r: { start: number; end: number }) => void;
}) {
  const t = useT(rsamMessages);
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [host, width] = useWidth<HTMLDivElement>();
  const theme = useThemeTick();
  const zone = useDisplayZone();
  const [cursor, setCursor] = useState<{ col: number; band: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  const nb = bands.length;
  const plotW = Math.max(0, width - PLOT_LEFT - PLOT_RIGHT);
  const plotH = Math.max(MIN_BAND_PX * nb, height - AXIS_H - TOP - FOOT_H);
  const bandPx = plotH / nb;
  const cols = Math.round(plotW);

  const grid = useMemo(() => data.map((d) => (d.columns ? toPixelColumns(d.columns, start, end, cols, d.step) : new Float32Array(cols).fill(NaN))), [data, start, end, cols]);
  const limits = useMemo(() => logLimits(grid), [grid]);

  // Log-frequency rows: each band's height follows its share of the log range.
  const rows = useMemo(() => {
    const lo = Math.log(bands[0]?.lo ?? 1);
    const span = Math.log(bands[nb - 1]?.hi ?? 2) - lo || 1;
    return bands.map((b) => {
      const y0 = plotH - ((Math.log(b.lo) - lo) / span) * plotH;
      const y1 = plotH - ((Math.log(b.hi) - lo) / span) * plotH;
      return { top: y1, height: y0 - y1 };
    });
  }, [bands, nb, plotH]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = plotH + AXIS_H + TOP;
    el.width = Math.round(width * dpr);
    el.height = Math.round(h * dpr);
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);
    const top = TOP;
    const muted = token("--c-fg-muted", "#4f5772");
    const line = token("--c-line", "#dfe3ee");
    const subtle = token("--c-fg-subtle", "#666d85");

    ctx.save();
    ctx.beginPath();
    ctx.rect(PLOT_LEFT, top, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = subtle;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    for (let x = -plotH; x < plotW; x += 6) {
      ctx.beginPath();
      ctx.moveTo(PLOT_LEFT + x, top + plotH);
      ctx.lineTo(PLOT_LEFT + x + plotH, top);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (limits && cols > 0) {
      const off = document.createElement("canvas");
      off.width = cols;
      off.height = nb;
      const octx = off.getContext("2d");
      if (octx) {
        const img = octx.createImageData(cols, nb);
        for (let b = 0; b < nb; b++) {
          const row = grid[b]!;
          for (let c = 0; c < cols; c++) {
            const k = colourIndex(row[c]!, limits.lo, limits.hi);
            if (k < 0) continue;
            const p = (b * cols + c) * 4;
            img.data[p] = COLOURMAP[k * 3]!;
            img.data[p + 1] = COLOURMAP[k * 3 + 1]!;
            img.data[p + 2] = COLOURMAP[k * 3 + 2]!;
            img.data[p + 3] = 255;
          }
        }
        octx.putImageData(img, 0, 0);
        ctx.imageSmoothingEnabled = false;
        for (let b = 0; b < nb; b++) ctx.drawImage(off, 0, b, cols, 1, PLOT_LEFT, top + rows[b]!.top, plotW, rows[b]!.height);
      }
    }
    ctx.restore();

    ctx.strokeStyle = line;
    ctx.strokeRect(PLOT_LEFT + 0.5, top + 0.5, plotW - 1, plotH - 1);
    ctx.fillStyle = muted;
    ctx.font = "12px Inter Variable, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const every = Math.ceil(18 / bandPx);
    const edges = [...bands.map((b) => b.lo), bands[nb - 1]?.hi ?? 0];
    edges.forEach((f, i) => {
      const last = edges.length - 1;
      if (i !== last && (i % every !== 0 || last - i < every)) return;
      const y = top + (i < nb ? rows[i]!.top + rows[i]!.height : rows[nb - 1]!.top);
      ctx.fillText(hzText(f), PLOT_LEFT - 6, y);
    });
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const { step, ticks } = timeTicks(start, end, Math.max(2, Math.floor(plotW / 110)));
    for (const tick of ticks) {
      const x = PLOT_LEFT + ((tick - start) / (end - start)) * plotW;
      ctx.strokeStyle = line;
      ctx.beginPath();
      ctx.moveTo(x, top + plotH);
      ctx.lineTo(x, top + plotH + 4);
      ctx.stroke();
      ctx.fillText(tickText(tick, step, end - start), x, top + plotH + 7);
    }
  }, [grid, limits, rows, bands, nb, width, plotW, plotH, cols, bandPx, start, end, theme, zone]);

  const colTime = (c: number) => start + ((c + 0.5) / Math.max(1, cols)) * (end - start);
  const valueText = (v: number) => (Number.isFinite(v) ? t("amplitudeValue", { value: formatNumber(v, { maximumFractionDigits: 0 }) }) : t("noData"));
  const readout = cursor
    ? t("spectroReadout", {
        time: fmtTime(colTime(cursor.col)),
        lo: hzText(bands[cursor.band]!.lo),
        hi: hzText(bands[cursor.band]!.hi),
        value: valueText(grid[cursor.band]?.[cursor.col] ?? NaN),
      })
    : "";
  const summary = useMemo(() => {
    if (!limits) return t("spectroEmpty", { start: fmtTime(start), end: fmtTime(end) });
    let best = -1;
    let bestV = -Infinity;
    grid.forEach((row, b) => {
      let s = 0;
      let n = 0;
      for (let i = 0; i < row.length; i++) if (Number.isFinite(row[i]!)) (s += row[i]!), n++;
      if (n && s / n > bestV) (bestV = s / n), (best = b);
    });
    return t("spectroSummary", {
      bands: nb,
      lo: hzText(bands[0]!.lo),
      hi: hzText(bands[nb - 1]!.hi),
      start: fmtTime(start),
      end: fmtTime(end),
      strongLo: hzText(bands[best]!.lo),
      strongHi: hzText(bands[best]!.hi),
    });
  }, [limits, grid, bands, nb, start, end, t, zone]);

  const toCol = (clientX: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r || plotW <= 0) return null;
    const x = clientX - r.left - PLOT_LEFT;
    return x < 0 || x >= plotW ? null : Math.floor((x / plotW) * cols);
  };
  const toBand = (clientY: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r) return null;
    const y = clientY - r.top - TOP;
    const i = rows.findIndex((row) => y >= row.top && y < row.top + row.height);
    return i < 0 ? null : i;
  };
  const onMove = (e: PointerEvent) => {
    const col = toCol(e.clientX);
    const band = toBand(e.clientY);
    setCursor(col !== null && band !== null ? { col, band } : null);
    if (drag && col !== null) setDrag({ ...drag, to: col });
  };
  const onUp = () => {
    if (drag && Math.abs(drag.to - drag.from) >= 4 && onRangeChange) {
      const a = Math.min(drag.from, drag.to);
      const b = Math.max(drag.from, drag.to) + 1;
      onRangeChange({ start: start + (a / cols) * (end - start), end: start + (b / cols) * (end - start) });
    }
    setDrag(null);
  };

  const onKey = (e: KeyboardEvent) => {
    const cur = cursor ?? { col: cols - 1, band: Math.floor(nb / 2) };
    const big = Math.max(1, Math.round(cols / 10));
    const next: Record<string, { col: number; band: number }> = {
      ArrowRight: { ...cur, col: cur.col + 1 },
      ArrowLeft: { ...cur, col: cur.col - 1 },
      PageUp: { ...cur, col: cur.col + big },
      PageDown: { ...cur, col: cur.col - big },
      Home: { ...cur, col: 0 },
      End: { ...cur, col: cols - 1 },
      ArrowUp: { ...cur, band: cur.band + 1 },
      ArrowDown: { ...cur, band: cur.band - 1 },
    };
    const n = next[e.key];
    if (!n || cols === 0) return;
    e.preventDefault();
    setCursor({ col: Math.max(0, Math.min(cols - 1, n.col)), band: Math.max(0, Math.min(nb - 1, n.band)) });
  };

  const cursorX = cursor ? PLOT_LEFT + ((cursor.col + 0.5) / Math.max(1, cols)) * plotW : 0;
  const selection = drag && drag.to !== drag.from ? { left: PLOT_LEFT + (Math.min(drag.from, drag.to) / cols) * plotW, width: (Math.abs(drag.to - drag.from) / cols) * plotW } : null;

  return (
    <figure aria-labelledby={`${id}-label`} aria-describedby={`${id}-summary`} className="m-0">
      <figcaption id={`${id}-label`} className="sr-only">
        {label}
      </figcaption>
      <div ref={host} className="relative w-full select-none" style={{ height: plotH + AXIS_H + TOP }}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${label}. ${summary}`}
          className="absolute inset-0 h-full w-full touch-none"
          style={{ cursor: onRangeChange ? "crosshair" : undefined }}
          onPointerMove={onMove}
          onPointerLeave={() => {
            setCursor(null);
            setDrag(null);
          }}
          onPointerDown={(e) => {
            const col = toCol(e.clientX);
            if (col !== null) setDrag({ from: col, to: col });
          }}
          onPointerUp={onUp}
        />
        <span className="absolute text-xs text-fg-muted" style={{ left: 0, top: plotH + TOP + 6 }} aria-hidden>
          {t("hz")}
        </span>
        {cursor && <div aria-hidden className="pointer-events-none absolute w-px bg-white" style={{ left: cursorX, top: TOP, height: plotH, boxShadow: OUTLINE }} />}
        {cursor && (
          <div
            aria-hidden
            className="pointer-events-none absolute border-y border-white"
            style={{ left: PLOT_LEFT, width: plotW, top: TOP + rows[cursor.band]!.top, height: rows[cursor.band]!.height, boxShadow: `${OUTLINE}, inset ${OUTLINE}` }}
          />
        )}
        {selection && <div aria-hidden className="pointer-events-none absolute bg-accent/20" style={{ left: selection.left, width: selection.width, top: TOP, height: plotH }} />}
      </div>
      <p id={`${id}-summary`} className="sr-only">
        {summary}
      </p>
      <div className="flex flex-wrap items-center gap-x-[var(--d-gap-l)] gap-y-[var(--d-gap-s)] lg:h-12 lg:flex-nowrap">
        <ColourLegend limits={limits} />
        <div
          role="slider"
          tabIndex={cols > 0 ? 0 : -1}
          aria-label={t("spectroCursor")}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, cols - 1)}
          aria-valuenow={cursor?.col ?? Math.max(0, cols - 1)}
          aria-valuetext={readout || summary}
          aria-describedby={`${id}-help`}
          title={t("spectroHelp")}
          onKeyDown={onKey}
          onFocus={() => cursor === null && cols > 0 && setCursor({ col: cols - 1, band: Math.floor(nb / 2) })}
          className="min-w-0 flex-1 rounded-md border border-line px-[min(0.75rem,var(--d-pad))] py-1.5 font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent"
        >
          {readout || "—"}
        </div>
      </div>
      <p id={`${id}-help`} className="sr-only">
        {t("spectroHelp")}
      </p>
    </figure>
  );
}

function ColourLegend({ limits }: { limits: { lo: number; hi: number } | null }) {
  const t = useT(rsamMessages);
  const stops = Array.from({ length: 11 }, (_, i) => `${colourCss(Math.round((i / 10) * 255))} ${i * 10}%`).join(", ");
  const ticks = limits ? [0, 0.5, 1].map((f) => compactNumber(10 ** (limits.lo + f * (limits.hi - limits.lo)))) : null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-[var(--d-gap)]" aria-label={t("legendLabel")} role="group">
      <div className="w-52">
        <div className="text-xs leading-4 text-fg-muted">{t("legendAmplitude")}</div>
        <div aria-hidden className="h-2.5 rounded-sm border border-line" style={{ background: `linear-gradient(to right, ${stops})` }} />
        <div className="flex justify-between text-xs leading-4 tabular-nums text-fg-muted">
          {ticks ? ticks.map((x, i) => <span key={i}>{x}</span>) : <span>—</span>}
        </div>
        {ticks && <span className="sr-only">{t("legendRange", { lo: ticks[0]!, hi: ticks[2]! })}</span>}
      </div>
      <div className="flex items-center gap-1.5 text-xs text-fg-muted">
        <span
          aria-hidden
          className="inline-block size-3 rounded-sm border border-line"
          style={{ background: "repeating-linear-gradient(135deg, var(--c-fg-subtle) 0 1px, transparent 1px 4px)" }}
        />
        {t("noData")}
      </div>
    </div>
  );
}
