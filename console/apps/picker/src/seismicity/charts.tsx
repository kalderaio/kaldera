/** Seismicity charts as SVG: each is one image named by a sentence, its numbers in the table or legend beside it. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatNumber } from "@kalderaio/app-sdk";
import { localParts } from "../shared/time";

export function useWidth(min = 280): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const width = Math.floor(e[0]?.contentRect.width ?? 0);
      if (width > 0) setW(Math.max(min, width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, w];
}

export type BinSeries = { key: string; label: string; color: string; values: number[] };

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Axis labels for bin starts: dates for daily bins, hours (with the date at midnight) for hourly bins. */
export function binLabel(t: number, bin: "day" | "hour", tz: string): string {
  const p = localParts(t, tz);
  if (bin === "day") return `${pad2(p.d)}/${pad2(p.mo)}`;
  return p.h === 0 ? `${pad2(p.d)}/${pad2(p.mo)}` : `${pad2(p.h)}:00`;
}

function labelEvery(n: number, width: number, px = 56): number {
  return Math.max(1, Math.ceil((n * px) / Math.max(1, width)));
}

export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Stacked bars of counts per bin, coloured by type. */
export function StackedBars({ label, bins, series, bin, tz, height = 150 }: { label: string; bins: number[]; series: BinSeries[]; bin: "day" | "hour"; tz: string; height?: number }) {
  const [ref, W] = useWidth();
  const left = 30;
  const bottom = 20;
  const n = Math.max(1, bins.length);
  const totals = bins.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  const max = niceMax(Math.max(1, ...totals));
  const plotW = W - left - 4;
  const bw = plotW / n;
  const h = height - bottom - 6;
  const every = labelEvery(n, plotW);
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={height} className="block overflow-visible">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={left} x2={W - 4} y1={6 + h * (1 - f)} y2={6 + h * (1 - f)} className="stroke-line" strokeWidth={1} />
            <text x={left - 6} y={6 + h * (1 - f)} textAnchor="end" dominantBaseline="middle" className="fill-fg-subtle text-xs tabular-nums">{formatNumber(max * f)}</text>
          </g>
        ))}
        {bins.map((b, i) => {
          let y = 6 + h;
          return (
            <g key={b}>
              {series.map((s) => {
                const v = s.values[i] ?? 0;
                if (!v) return null;
                const bh = (v / max) * h;
                y -= bh;
                return <rect key={s.key} x={left + i * bw + bw * 0.1} y={y} width={Math.max(1, bw * 0.8)} height={bh} fill={s.color}><title>{`${binLabel(b, bin, tz)} · ${s.label}: ${v}`}</title></rect>;
              })}
              {i % every === 0 && (
                <text x={left + i * bw + bw / 2} y={height - 4} textAnchor="middle" className="fill-fg-muted text-xs">{binLabel(b, bin, tz)}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Counts per type as small multiples: one row per type, each on its own scale (its maximum is printed), sharing
 * the time axis at the bottom.
 */
export function SmallMultiples({ bins, series, bin, tz, rowHeight = 46, describe, maxLabel }: { bins: number[]; series: BinSeries[]; bin: "day" | "hour"; tz: string; rowHeight?: number; describe: (s: BinSeries, total: number, max: number) => string; maxLabel: (max: number) => string }) {
  const [ref, W] = useWidth();
  const left = 96;
  const right = 64;
  const n = Math.max(1, bins.length);
  const plotW = W - left - right;
  const bw = plotW / n;
  const every = labelEvery(n, plotW);
  const axisH = 18;
  return (
    <div ref={ref} className="w-full">
      {series.map((s) => {
        const total = s.values.reduce((a, b) => a + b, 0);
        const max = Math.max(0, ...s.values);
        const h = rowHeight - 8;
        return (
          <svg key={s.key} role="img" aria-label={describe(s, total, max)} width={W} height={rowHeight} className="block border-b border-line/70">
            <rect x={0} y={rowHeight / 2 - 5} width={10} height={10} rx={2} fill={s.color} />
            <text x={16} y={rowHeight / 2} dominantBaseline="middle" className="fill-fg text-[12px] font-semibold">{s.key}</text>
            <text x={left - 8} y={rowHeight / 2} dominantBaseline="middle" textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{formatNumber(total)}</text>
            {s.values.map((v, i) =>
              v > 0 ? (
                <rect key={i} x={left + i * bw + (bw > 4 ? 1 : 0)} y={4 + h * (1 - v / Math.max(1, max))} width={Math.max(1, bw - (bw > 4 ? 2 : 0))} height={(h * v) / Math.max(1, max)} fill={s.color}>
                  <title>{`${binLabel(bins[i]!, bin, tz)} · ${s.key}: ${v}`}</title>
                </rect>
              ) : null,
            )}
            <text x={W - right + 6} y={10} className="fill-fg-subtle text-xs tabular-nums">{max > 0 ? maxLabel(max) : ""}</text>
          </svg>
        );
      })}
      <svg aria-hidden width={W} height={axisH} className="block">
        {bins.map((b, i) =>
          i % every === 0 ? (
            <text key={b} x={left + i * bw + bw / 2} y={12} textAnchor="middle" className="fill-fg-muted text-xs">{binLabel(b, bin, tz)}</text>
          ) : null,
        )}
      </svg>
    </div>
  );
}

/** Energy per bin (bars, left axis) and cumulative energy over the range (line, right axis), in MJ. */
export function EnergyChart({ label, bins, energyJ, bin, tz, color, lineColor, unit, height = 220, legend }: { label: string; bins: number[]; energyJ: number[]; bin: "day" | "hour"; tz: string; color: string; lineColor: string; unit: string; height?: number; legend?: ReactNode }) {
  const [ref, W] = useWidth();
  const left = 52;
  const right = 60;
  const bottom = 20;
  const top = 8;
  const n = Math.max(1, bins.length);
  const plotW = W - left - right;
  const bw = plotW / n;
  const h = height - top - bottom;
  const mj = energyJ.map((j) => j / 1e6);
  const cum: number[] = [];
  mj.reduce((s, v, i) => ((cum[i] = s + v), s + v), 0);
  const maxBar = niceMax(Math.max(0, ...mj));
  const maxCum = niceMax(cum[cum.length - 1] ?? 0);
  const every = labelEvery(n, plotW);
  const fmt = (v: number) => formatNumber(v, { notation: "compact", maximumFractionDigits: 1 });
  const path = cum.map((v, i) => `${i ? "L" : "M"}${(left + (i + 0.5) * bw).toFixed(1)},${(top + h * (1 - v / maxCum)).toFixed(1)}`).join("");
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={height} className="block overflow-visible">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={left} x2={W - right} y1={top + h * (1 - f)} y2={top + h * (1 - f)} className="stroke-line" strokeWidth={1} />
            <text x={left - 6} y={top + h * (1 - f)} textAnchor="end" dominantBaseline="middle" className="fill-fg-subtle text-xs tabular-nums">{fmt(maxBar * f)}</text>
            <text x={W - right + 6} y={top + h * (1 - f)} dominantBaseline="middle" className="text-xs tabular-nums" fill={lineColor}>{fmt(maxCum * f)}</text>
          </g>
        ))}
        <text x={4} y={top - 2} className="fill-fg-muted text-xs">{unit}</text>
        {mj.map((v, i) =>
          v > 0 ? (
            <rect key={i} x={left + i * bw + bw * 0.12} y={top + h * (1 - v / maxBar)} width={Math.max(1, bw * 0.76)} height={(h * v) / maxBar} fill={color}>
              <title>{`${binLabel(bins[i]!, bin, tz)}: ${formatNumber(v, { maximumFractionDigits: 2 })} ${unit}`}</title>
            </rect>
          ) : null,
        )}
        <path d={path} fill="none" stroke={lineColor} strokeWidth={2} strokeLinejoin="round" />
        {bins.map((b, i) =>
          i % every === 0 ? (
            <text key={b} x={left + i * bw + bw / 2} y={height - 4} textAnchor="middle" className="fill-fg-muted text-xs">{binLabel(b, bin, tz)}</text>
          ) : null,
        )}
      </svg>
      {legend}
    </div>
  );
}
