/** Counts per type per bin over the period, stacked and coloured by type (hours for a daily report, days otherwise). */
import { formatNumber } from "@openkaldera/app-sdk";
import { binLabel, labelEvery, niceMax, useWidth } from "../../shared/chart";

export type Series = { key: string; label: string; color: string; values: number[] };

export function CountsChart({ label, bins, series, bin, tz, height = 170 }: { label: string; bins: number[]; series: Series[]; bin: "hour" | "day"; tz: string; height?: number }) {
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
                return (
                  <rect key={s.key} x={left + i * bw + bw * 0.12} y={y} width={Math.max(1, bw * 0.76)} height={bh} fill={s.color}>
                    <title>{`${binLabel(b, bin, tz)} · ${s.label}: ${v}`}</title>
                  </rect>
                );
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
