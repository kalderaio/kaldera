/**
 * A log-log line plot in SVG for spectra and responses: recessive decade grid, thin series, shaded bands, marker
 * lines, and a crosshair readout that follows the pointer or the arrow keys.
 */
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { decade, formatHz, hzTick, logTicks } from "./units";
import { useWidth } from "./useWidth";

export type LogSeries = { id: string; label: string; color: string; dashed?: boolean; f: ArrayLike<number>; v: ArrayLike<number> };
export type LogBand = { lo: number; hi: number; label: string; fill: string };
export type LogMarker = { f: number; label: string; color: string };

const M = { top: 8, right: 10, bottom: 30, left: 46 };

function extent(series: LogSeries[], x: [number, number]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series)
    for (let i = 0; i < s.f.length; i++) {
      const v = s.v[i]!;
      if (s.f[i]! < x[0] || s.f[i]! > x[1] || !(v > 0)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  if (!(hi > 0)) return null;
  // At most eight decades below the top keep a deep notch from flattening the rest.
  lo = Math.max(lo, hi * 1e-8);
  return [lo / 1.6, hi * 1.6];
}

function nearest(f: ArrayLike<number>, at: number): number {
  let a = 0;
  let b = f.length - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (f[m]! < at) a = m;
    else b = m;
  }
  return Math.abs(Math.log(f[a]! / at)) < Math.abs(Math.log(f[b]! / at)) ? a : b;
}

export function LogPlot({
  label,
  description,
  height,
  x,
  series,
  bands = [],
  markers = [],
  hline,
  xLabel,
  yLabel,
  format,
}: {
  label: string;
  description?: string;
  height: number;
  x: [number, number];
  series: LogSeries[];
  bands?: LogBand[];
  markers?: LogMarker[];
  hline?: { v: number; label: string };
  xLabel: string;
  yLabel: string;
  format: (v: number) => string;
}) {
  const [wrap, width] = useWidth<HTMLDivElement>(320);
  const [cursor, setCursor] = useState<number | null>(null);
  const descId = useId();
  const y = useMemo(() => {
    const e = extent(series, x);
    if (!e || !hline) return e;
    return [Math.min(e[0], hline.v / 1.6), Math.max(e[1], hline.v * 1.6)] as [number, number];
  }, [series, x, hline]);
  const iw = Math.max(40, width - M.left - M.right);
  const ih = Math.max(30, height - M.top - M.bottom);
  const lx = (f: number) => M.left + (Math.log(f / x[0]) / Math.log(x[1] / x[0])) * iw;
  const ly = (v: number) => (y ? M.top + ih - (Math.log(v / y[0]) / Math.log(y[1] / y[0])) * ih : 0);
  const xt = logTicks(x[0], x[1], Math.max(2, Math.floor(iw / 48)));
  const yt = y ? logTicks(y[0], y[1], Math.max(2, Math.floor(ih / 22))) : [];
  const paths = series.map((s) => {
    let d = "";
    let pen = false;
    for (let i = 0; i < s.f.length; i++) {
      const f = s.f[i]!;
      const v = s.v[i]!;
      if (f < x[0] || f > x[1] || !(v > 0) || !y) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${lx(f).toFixed(1)},${ly(Math.max(v, y[0])).toFixed(1)}`;
      pen = true;
    }
    return d;
  });
  const fromX = (px: number) => x[0] * Math.exp(((px - M.left) / iw) * Math.log(x[1] / x[0]));
  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 1.25 : 1.05;
    const at = cursor ?? Math.sqrt(x[0] * x[1]);
    if (e.key === "ArrowRight") setCursor(Math.min(x[1], at * step));
    else if (e.key === "ArrowLeft") setCursor(Math.max(x[0], at / step));
    else if (e.key === "Escape") setCursor(null);
    else return;
    e.preventDefault();
  };
  const readout = cursor !== null && y ? series.map((s) => (s.f.length ? { s, i: nearest(s.f, cursor) } : null)).filter((r) => r !== null) : [];
  const cx = cursor !== null ? lx(cursor) : 0;

  return (
    <div ref={wrap} className="relative w-full">
      <svg
        role="img"
        aria-label={label}
        aria-describedby={description ? descId : undefined}
        tabIndex={0}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - r.left;
          setCursor(px >= M.left && px <= M.left + iw ? fromX(px) : null);
        }}
        onPointerLeave={() => setCursor(null)}
        onKeyDown={onKey}
        onBlur={() => setCursor(null)}
      >
        {bands.map((b) => (
          <rect key={b.label} x={lx(Math.max(b.lo, x[0]))} y={M.top} width={Math.max(0, lx(Math.min(b.hi, x[1])) - lx(Math.max(b.lo, x[0])))} height={ih} fill={b.fill} />
        ))}
        {xt.map((k) => (
          <g key={`x${k}`}>
            <line x1={lx(10 ** k)} x2={lx(10 ** k)} y1={M.top} y2={M.top + ih} stroke="var(--c-line)" />
            <text x={lx(10 ** k)} y={M.top + ih + 14} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">
              {hzTick(k)}
            </text>
          </g>
        ))}
        {yt.map((k) => (
          <g key={`y${k}`}>
            <line x1={M.left} x2={M.left + iw} y1={ly(10 ** k)} y2={ly(10 ** k)} stroke="var(--c-line)" />
            <text x={M.left - 4} y={ly(10 ** k) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
              {decade(k)}
            </text>
          </g>
        ))}
        <rect x={M.left} y={M.top} width={iw} height={ih} fill="none" stroke="var(--c-line)" />
        <text x={M.left + iw} y={height - 2} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
          {xLabel}
        </text>
        <text x={M.left - 4} y={height - 2} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
          {yLabel}
        </text>
        {hline && y && (
          <g>
            <line x1={M.left} x2={M.left + iw} y1={ly(hline.v)} y2={ly(hline.v)} stroke="var(--c-warn)" strokeDasharray="4 3" />
            <text x={M.left + 4} y={ly(hline.v) - 4} fontSize={12} fill="var(--c-warn)">
              {hline.label}
            </text>
          </g>
        )}
        {paths.map((d, i) => (
          <path key={series[i]!.id} d={d} fill="none" stroke={series[i]!.color} strokeWidth={series[i]!.dashed ? 1.5 : 2} strokeDasharray={series[i]!.dashed ? "5 3" : undefined} strokeLinejoin="round" />
        ))}
        {markers.map((m) =>
          m.f >= x[0] && m.f <= x[1] ? (
            <g key={m.label}>
              <line x1={lx(m.f)} x2={lx(m.f)} y1={M.top} y2={M.top + ih} stroke={m.color} strokeWidth={1.5} strokeDasharray="2 2" />
              <circle cx={lx(m.f)} cy={M.top + 5} r={4} fill={m.color} stroke="var(--c-surface)" strokeWidth={2} />
            </g>
          ) : null,
        )}
        {cursor !== null && y && (
          <g pointerEvents="none">
            <line x1={cx} x2={cx} y1={M.top} y2={M.top + ih} stroke="var(--c-fg-muted)" />
            {readout.map((r) => (
              <circle key={r.s.id} cx={lx(r.s.f[r.i]!)} cy={ly(Math.max(r.s.v[r.i]!, y[0]))} r={4} fill={r.s.color} stroke="var(--c-surface)" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {description && (
        <p id={descId} className="sr-only">
          {description}
        </p>
      )}
      {cursor !== null && readout.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute top-2 z-10 rounded-md border border-line bg-surface px-2 py-1 text-xs shadow-card"
          style={cx > width / 2 ? { right: width - cx + 8 } : { left: cx + 8 }}
        >
          <div className="font-semibold tabular-nums text-fg">{`${formatHz(cursor)} Hz`}</div>
          {readout.map((r) => (
            <div key={r.s.id} className="flex items-center gap-1.5 tabular-nums text-fg-muted">
              <span aria-hidden className="inline-block h-0.5 w-3" style={{ background: r.s.color }} />
              <span className="text-fg">{r.s.label}</span>
              <span>{format(r.s.v[r.i]!)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
