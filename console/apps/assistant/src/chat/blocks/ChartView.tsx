import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { formatDateTime, formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import { intlTag } from "@openkaldera/i18n";
import { BarList } from "@openkaldera/ui";
import { COLORMAP } from "@openkaldera/wavecharts/spectrogram";
import type { ChartBlock } from "../../contract_gen";
import { assistantMessages } from "../../messages";
import { extent, num, numberText, seconds, seriesColour, timeText, token, type Row } from "./rows";

type T = ReturnType<typeof useT<keyof typeof assistantMessages.en>>;

export type PlotSeries = {
  key: string;
  label: string;
  unit?: string;
  scale: "y" | "y2";
  colour: string;
  /** Points only, no line (scatter). */
  points: boolean;
  /** An edge of an envelope band: drawn thin. */
  edge: boolean;
  dash?: number[];
  values: (number | null)[];
};

export type PlotSpec = {
  time: boolean;
  x: number[];
  series: PlotSeries[];
  /** Pairs of series indexes (upper, lower) filled between. */
  bands: [number, number][];
  markers: { t: number; label: string }[];
};

/** Dashes for series 5 to 8, so a series never rests on colour alone where hues come close. */
const DASHES: (number[] | undefined)[] = [undefined, undefined, undefined, undefined, [6, 3], [2, 3], [8, 3, 2, 3], [4, 4]];

/** A time series, scatter or envelope as aligned columns for uPlot: x sorted, right-axis series on their own scale. */
export function plotSpec(block: ChartBlock, rows: Row[], markers: Row[] = [], colour: (i: number) => string = (i) => seriesColour(i)): PlotSpec {
  const xKey = block.x ?? "x";
  const time = block.chart !== "scatter";
  const pts = rows
    .map((r) => ({ x: time ? seconds(r[xKey]) : num(r[xKey]), r }))
    .filter((p): p is { x: number; r: Row } => p.x !== null)
    .sort((a, b) => a.x - b.x);
  const keys = new Set(block.series.map((s) => s.key));
  const envelope = block.chart === "envelope" && keys.has("min") && keys.has("max");
  const series: PlotSeries[] = block.series.map((s, i) => {
    const edge = envelope && (s.key === "min" || s.key === "max");
    return {
      key: s.key,
      label: s.label,
      unit: s.unit,
      scale: s.axis === "right" ? "y2" : "y",
      colour: colour(edge ? 0 : i),
      points: block.chart === "scatter",
      edge,
      dash: DASHES[i],
      values: pts.map((p) => num(p.r[s.key])),
    };
  });
  const bands: [number, number][] = envelope ? [[series.findIndex((s) => s.key === "max"), series.findIndex((s) => s.key === "min")]] : [];
  const marks = markers.flatMap((m) => {
    const t = seconds(m.t);
    return t === null ? [] : [{ t, label: typeof m.label === "string" ? m.label : "" }];
  });
  return { time, x: pts.map((p) => p.x), series, bands, markers: marks };
}

/** A sentence for screen readers when the service gave no summary: how many series and points, over what span, each range. */
export function autoSummary(t: T, block: ChartBlock, rows: Row[]): string {
  const xKey = block.x ?? "x";
  const xs = rows.map((r) => (block.chart === "bar" ? null : block.chart === "scatter" ? num(r[xKey]) : seconds(r[xKey]))).filter((v): v is number => v !== null);
  const fmt = (v: number) => (block.chart === "scatter" ? numberText(v) : timeText(v));
  const span = xs.length > 1 ? t("chartSpan", { start: fmt(Math.min(...xs)), end: fmt(Math.max(...xs)) }) : "";
  const head = t("chartAuto", { series: block.series.length, points: rows.length, span });
  const ranges = block.series.flatMap((s) => {
    const e = extent(rows, s.key);
    return e ? [t("seriesRange", { label: s.label, min: numberText(e.min, s.unit), max: numberText(e.max, s.unit) })] : [];
  });
  return [head, ...ranges.map((r) => `${r}.`)].join(" ");
}

export function markersText(t: T, markers: Row[]): string {
  const list = markers
    .map((m) => [timeText(m.t), typeof m.label === "string" ? m.label : ""].filter(Boolean).join(" "))
    .filter(Boolean);
  return list.length ? t("markers", { count: list.length, list: list.join("; ") }) : "";
}

/** The chart for a chart block: uPlot for lines, points and envelopes, bar lists for categories, a canvas heatmap for bands over time. */
export function ChartView({ block, rows, markers, label }: { block: ChartBlock; rows: Row[]; markers: Row[]; label: string }) {
  if (block.chart === "bar") return <Bars block={block} rows={rows} />;
  if (block.chart === "spectrogram") return <Heatmap block={block} rows={rows} label={label} />;
  return <Plot block={block} rows={rows} markers={markers} label={label} />;
}

function Bars({ block, rows }: { block: ChartBlock; rows: Row[] }) {
  const xKey = block.x ?? "x";
  return (
    <div className="flex flex-col gap-3">
      {block.series.map((s) => {
        const items = rows.map((r, i) => ({ key: `${i}`, label: String(r[xKey] ?? "—"), count: num(r[s.key]) ?? 0 }));
        const name = s.unit ? `${s.label} (${s.unit})` : s.label;
        return (
          <div key={s.key}>
            {block.series.length > 1 && <p className="mb-1 text-xs font-medium text-fg-muted">{name}</p>}
            <BarList label={name} items={items} max={items.length} />
          </div>
        );
      })}
    </div>
  );
}

function useThemeTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => setTick((n) => n + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => mo.disconnect();
  }, []);
  return tick;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const w = Math.floor(e[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

const tickTime = (sec: number, span: number) =>
  formatDateTime(sec * 1000, span > 2 * 86400 ? { month: "short", day: "2-digit" } : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const compact = (v: number) => {
  const tag = intlTag();
  return Math.abs(v) >= 10_000 ? new Intl.NumberFormat(tag === "en-GB" ? "en-US" : tag, { notation: "compact", maximumFractionDigits: 1 }).format(v) : formatNumber(v, { maximumFractionDigits: 3 });
};

function Legend({ spec }: { spec: PlotSpec }) {
  const t = useT(assistantMessages);
  const shown = spec.series.filter((s) => !s.edge);
  const band = spec.bands.length ? spec.series[spec.bands[0]![0]] : null;
  if (!band && shown.length < 2 && !spec.series.some((s) => s.scale === "y2")) return null;
  return (
    <ul aria-label={t("legend")} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted">
      {band && (
        <li className="flex items-center gap-1">
          <span aria-hidden className="inline-block h-2.5 w-4 rounded-sm" style={{ background: band.colour, opacity: 0.35 }} />
          {t("envelopeBand", { label: band.unit ? `${band.label} (${band.unit})` : band.label })}
        </li>
      )}
      {shown.map((s) => (
        <li key={s.key} className="flex items-center gap-1">
          <svg aria-hidden width="16" height="8" className="shrink-0">
            {s.points ? <circle cx="8" cy="4" r="3" fill={s.colour} /> : <line x1="0" y1="4" x2="16" y2="4" stroke={s.colour} strokeWidth="2" strokeDasharray={s.dash?.join(" ")} />}
          </svg>
          <span>
            {s.unit ? `${s.label} (${s.unit})` : s.label}
            {s.scale === "y2" && ` · ${t("rightAxis")}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Plot({ block, rows, markers, label }: { block: ChartBlock; rows: Row[]; markers: Row[]; label: string }) {
  const theme = useThemeTick();
  const spec = useMemo(() => plotSpec(block, rows, markers), [block, rows, markers, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const zone = useDisplayZone();
  const [host, width] = useWidth();
  const [readout, setReadout] = useState("");
  const height = 180;

  useEffect(() => {
    const el = host.current;
    if (!el || width === 0) return;
    const muted = token("--c-fg-muted", "#4f5772");
    const grid = token("--c-line", "#dfe3ee");
    const fg = token("--c-fg", "#121735");
    const font = "12px Inter Variable, system-ui, sans-serif";
    const axis = { stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 }, font };
    const right = spec.series.some((s) => s.scale === "y2");
    const unitOf = (scale: "y" | "y2") => [...new Set(spec.series.filter((s) => s.scale === scale && s.unit).map((s) => s.unit!))].join(", ");
    const span = spec.x.length > 1 ? spec.x[spec.x.length - 1]! - spec.x[0]! : 0;
    const opts: uPlot.Options = {
      width,
      height,
      legend: { show: false },
      cursor: { points: { show: false }, drag: { x: false, y: false } },
      scales: { x: { time: spec.time }, y: { auto: true }, ...(right ? { y2: { auto: true } } : {}) },
      series: [
        {},
        ...spec.series.map((s) => ({
          label: s.label,
          scale: s.scale,
          stroke: s.colour,
          width: s.edge ? 1 : 2,
          dash: s.dash,
          spanGaps: false,
          ...(s.points ? { paths: () => null, points: { show: true, size: 8, fill: s.colour, stroke: s.colour } } : { points: { show: false } }),
        })),
      ],
      bands: spec.bands.map(([hi, lo]) => ({ series: [hi + 1, lo + 1] as [number, number], fill: `${spec.series[hi]!.colour}40` })),
      axes: [
        { ...axis, values: (_u: uPlot, ticks: number[]) => ticks.map((v) => (spec.time ? tickTime(v, span) : compact(v))) },
        { ...axis, scale: "y", size: 56, label: unitOf("y") || undefined, labelSize: unitOf("y") ? 16 : 0, labelFont: font, values: (_u: uPlot, ticks: number[]) => ticks.map(compact) },
        ...(right ? [{ ...axis, scale: "y2", side: 1, size: 56, grid: { show: false }, label: unitOf("y2") || undefined, labelSize: unitOf("y2") ? 16 : 0, labelFont: font, values: (_u: uPlot, ticks: number[]) => ticks.map(compact) }] : []),
      ],
      hooks: {
        draw: [
          (u) => {
            if (!spec.markers.length) return;
            const ctx = u.ctx;
            const dpr = window.devicePixelRatio || 1;
            ctx.save();
            ctx.strokeStyle = fg;
            ctx.fillStyle = fg;
            ctx.globalAlpha = 0.7;
            ctx.setLineDash([4 * dpr, 3 * dpr]);
            ctx.lineWidth = dpr;
            ctx.font = `${12 * dpr}px Inter Variable, system-ui, sans-serif`;
            for (const m of spec.markers) {
              const x = Math.round(u.valToPos(m.t, "x", true));
              if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
              ctx.beginPath();
              ctx.moveTo(x, u.bbox.top);
              ctx.lineTo(x, u.bbox.top + u.bbox.height);
              ctx.stroke();
              if (m.label) ctx.fillText(m.label, x + 3 * dpr, u.bbox.top + 12 * dpr);
            }
            ctx.restore();
          },
        ],
        setCursor: [
          (u) => {
            const i = u.cursor.idx;
            if (i === null || i === undefined) return setReadout("");
            const x = spec.x[i]!;
            const vals = spec.series.flatMap((s) => (s.values[i] === null ? [] : [`${s.label} ${numberText(s.values[i]!, s.unit)}`]));
            setReadout([spec.time ? timeText(x) : numberText(x), ...vals].join(" · "));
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
          u = new UPlot({ ...opts, tzDate: (ts) => UPlot.tzDate(new Date(ts * 1000), zone) }, [spec.x, ...spec.series.map((s) => s.values)] as uPlot.AlignedData, el);
        } catch {
          // No 2D canvas (a test DOM): the summary and the table still say it all.
          u = null;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      u?.destroy();
    };
  }, [spec, width, host, zone]);

  return (
    <div className="flex flex-col gap-1">
      <Legend spec={spec} />
      <div ref={host} role="img" aria-label={label} style={{ height }} className="w-full" />
      <p aria-hidden className="min-h-4 truncate font-mono text-xs text-fg-muted">
        {readout}
      </p>
    </div>
  );
}

/** Bands over time as cells coloured by amplitude (log scale when every value is positive), lowest band at the bottom. */
export function heatGrid(block: ChartBlock, rows: Row[]): { t: number[]; grid: (number | null)[][]; lo: number; hi: number; log: boolean } {
  const xKey = block.x ?? "x";
  const pts = rows
    .map((r) => ({ x: seconds(r[xKey]), r }))
    .filter((p): p is { x: number; r: Row } => p.x !== null)
    .sort((a, b) => a.x - b.x);
  const grid = block.series.map((s) => pts.map((p) => num(p.r[s.key])));
  const all = grid.flat().filter((v): v is number => v !== null);
  const log = all.length > 0 && all.every((v) => v > 0);
  const scaled = all.map((v) => (log ? Math.log10(v) : v));
  const lo = scaled.length ? Math.min(...scaled) : 0;
  const hi = scaled.length ? Math.max(...scaled) : 1;
  return { t: pts.map((p) => p.x), grid, lo, hi, log };
}

function Heatmap({ block, rows, label }: { block: ChartBlock; rows: Row[]; label: string }) {
  const t = useT(assistantMessages);
  const canvas = useRef<HTMLCanvasElement>(null);
  const heat = useMemo(() => heatGrid(block, rows), [block, rows]);
  const [cursor, setCursor] = useState<{ col: number; band: number } | null>(null);
  const id = useId();
  const nb = block.series.length;
  const cols = heat.t.length;
  const bandPx = nb > 12 ? 12 : 16;

  useEffect(() => {
    const el = canvas.current;
    if (!el || cols === 0 || nb === 0) return;
    el.width = cols;
    el.height = nb;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const img = ctx.createImageData(cols, nb);
    const span = heat.hi - heat.lo || 1;
    heat.grid.forEach((row, b) => {
      const y = nb - 1 - b;
      row.forEach((v, c) => {
        if (v === null || (heat.log && v <= 0)) return;
        const k = Math.max(0, Math.min(255, Math.round((((heat.log ? Math.log10(v) : v) - heat.lo) / span) * 255)));
        const p = (y * cols + c) * 4;
        img.data[p] = COLORMAP[k * 3]!;
        img.data[p + 1] = COLORMAP[k * 3 + 1]!;
        img.data[p + 2] = COLORMAP[k * 3 + 2]!;
        img.data[p + 3] = 255;
      });
    });
    ctx.putImageData(img, 0, 0);
  }, [heat, cols, nb]);

  const strongest = useMemo(() => {
    let best = -1;
    let bestV = -Infinity;
    heat.grid.forEach((row, b) => {
      const v = row.filter((x): x is number => x !== null);
      const mean = v.length ? v.reduce((s, x) => s + x, 0) / v.length : -Infinity;
      if (mean > bestV) (bestV = mean), (best = b);
    });
    return best >= 0 ? block.series[best]!.label : null;
  }, [heat, block.series]);

  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const col = Math.floor(((e.clientX - r.left) / r.width) * cols);
    const band = nb - 1 - Math.floor(((e.clientY - r.top) / r.height) * nb);
    setCursor(col >= 0 && col < cols && band >= 0 && band < nb ? { col, band } : null);
  };
  const s = cursor ? block.series[cursor.band]! : null;
  const v = cursor ? heat.grid[cursor.band]![cursor.col] : null;
  const readout = cursor && s ? `${timeText(heat.t[cursor.col])} · ${s.label} ${v === null || v === undefined ? "—" : numberText(v, s.unit)}` : "";
  const stops = Array.from({ length: 9 }, (_, i) => {
    const k = Math.round((i / 8) * 255);
    return `rgb(${COLORMAP[k * 3]} ${COLORMAP[k * 3 + 1]} ${COLORMAP[k * 3 + 2]}) ${i * 12.5}%`;
  }).join(", ");
  const edge = (x: number) => numberText(heat.log ? 10 ** x : x, block.series[0]?.unit);

  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <ul aria-hidden className="flex flex-col-reverse text-xs leading-none text-fg-muted">
          {block.series.map((b) => (
            <li key={b.key} className="flex items-center justify-end truncate" style={{ height: bandPx }}>
              {nb > 12 && block.series.indexOf(b) % 2 ? "" : b.label}
            </li>
          ))}
        </ul>
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          aria-describedby={`${id}-strong`}
          onPointerMove={onMove}
          onPointerLeave={() => setCursor(null)}
          className="w-full rounded-sm bg-surface-2"
          style={{ height: bandPx * nb, imageRendering: "pixelated" }}
        />
        <span />
        <div aria-hidden className="flex justify-between text-xs tabular-nums text-fg-muted">
          <span>{cols ? timeText(heat.t[0]) : ""}</span>
          <span>{cols > 1 ? timeText(heat.t[cols - 1]) : ""}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
        <span className="flex items-center gap-1.5">
          {t("spectroAmplitude")}
          <span aria-hidden className="tabular-nums">{edge(heat.lo)}</span>
          <span aria-hidden className="inline-block h-2.5 w-24 rounded-sm border border-line" style={{ background: `linear-gradient(to right, ${stops})` }} />
          <span aria-hidden className="tabular-nums">{edge(heat.hi)}</span>
        </span>
        <span id={`${id}-strong`} className="sr-only">
          {strongest ? t("spectroStrongest", { band: strongest }) : ""}
        </span>
      </div>
      <p aria-hidden className="min-h-4 truncate font-mono text-xs text-fg-muted">
        {readout}
      </p>
    </div>
  );
}
