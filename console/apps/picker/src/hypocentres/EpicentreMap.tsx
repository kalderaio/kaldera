/** Epicentres in kilometres from the summit, with the stations, on a square grid. */
import { useState, type PointerEvent } from "react";
import { type StationPosition } from "../api";
import { markerRadius, ticks } from "./geometry";
import { Common, Dot, Links, M, useWidth } from "./marks";
import { thinPath, type Pt } from "./relocate/selection";

/** A lasso drawn by dragging on the map, in km east and north of the summit. */
export type Lasso = { polygon: Pt[]; onDraw: (polygon: Pt[]) => void };

export function EpicentreMap(c: Common & { half: number; stations: (StationPosition & { x: number; y: number })[]; lasso?: Lasso; height?: number }) {
  const [ref, w] = useWidth(260);
  const [drawing, setDrawing] = useState<Pt[] | null>(null);
  const size = Math.max(200, Math.min(w, c.height ?? 720));
  const inner = size - M.l - M.r;
  const sx = (x: number) => M.l + ((x + c.half) / (2 * c.half)) * inner;
  const sy = (y: number) => M.t + ((c.half - y) / (2 * c.half)) * inner;
  const tk = ticks(-c.half, c.half, 6);
  const toPt = (e: PointerEvent<SVGSVGElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = size / (r.width || size);
    const px = (e.clientX - r.left) * k;
    const py = (e.clientY - r.top) * k;
    return [((px - M.l) / inner) * 2 * c.half - c.half, c.half - ((py - M.t) / inner) * 2 * c.half];
  };
  const lassoProps = c.lasso && {
    onPointerDown: (e: PointerEvent<SVGSVGElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrawing([toPt(e)]);
    },
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => drawing && setDrawing([...drawing, toPt(e)]),
    onPointerUp: () => {
      if (drawing) c.lasso!.onDraw(thinPath(drawing, c.half / 100));
      setDrawing(null);
    },
    onPointerCancel: () => setDrawing(null),
  };
  const ring = drawing ?? c.lasso?.polygon ?? [];
  return (
    <div ref={ref}>
      <svg role="img" aria-label={c.label} width={size} height={size} className={c.lasso ? "mx-auto block max-w-full cursor-crosshair touch-none font-sans select-none" : "mx-auto block max-w-full font-sans"} {...lassoProps}>
        {tk.map((v) => (
          <g key={v}>
            <line x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + inner} stroke="var(--c-line)" strokeWidth={v === 0 ? 1.2 : 0.6} strokeDasharray={v === 0 ? "4 3" : undefined} />
            <line x1={M.l} x2={M.l + inner} y1={sy(v)} y2={sy(v)} stroke="var(--c-line)" strokeWidth={v === 0 ? 1.2 : 0.6} strokeDasharray={v === 0 ? "4 3" : undefined} />
            <text x={sx(v)} y={M.t + inner + 16} textAnchor="middle" className="fill-fg-muted text-xs tabular-nums">{v}</text>
            <text x={M.l - 6} y={sy(v) + 4} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{v}</text>
          </g>
        ))}
        <text x={M.l + inner} y={M.t + inner + 28} textAnchor="end" className="fill-fg-muted text-xs">{c.axes.east}</text>
        <text x={M.l} y={M.t - 3} className="fill-fg-muted text-xs">{c.axes.north}</text>
        {/* The summit at the centre */}
        <path d={`M ${sx(0)} ${sy(0) - 9} l 8 13 h -16 z`} fill="var(--c-surface)" stroke="var(--c-fg)" strokeWidth={1.5}>
          <title>{c.axes.summit}</title>
        </path>
        <Links c={c} at={(p) => [sx(p.x), sy(p.y)]} />
        {c.placed.map((p) => (
          <Dot key={p.key} p={p} cx={sx(p.x)} cy={sy(p.y)} r={markerRadius(p.magnitude)} c={c} />
        ))}
        {c.stations.map((s) => (
          <g key={`${s.network}.${s.code}`}>
            <path d={`M ${sx(s.x)} ${sy(s.y) - 6} l 5.5 9 h -11 z`} fill="var(--c-accent)" stroke="var(--c-surface)" strokeWidth={1}>
              <title>{`${s.network}.${s.code} · ${Math.round(s.elevation_m)} m`}</title>
            </path>
            {c.stations.length <= 25 && <text x={sx(s.x) + 7} y={sy(s.y) + 3} className="fill-fg text-xs font-semibold">{s.code}</text>}
          </g>
        ))}
        {ring.length > 1 && (
          <polygon points={ring.map(([x, y]) => `${sx(x)},${sy(y)}`).join(" ")} fill="var(--c-accent)" fillOpacity={0.08} stroke="var(--c-accent)" strokeWidth={1.5} strokeDasharray="5 3" pointerEvents="none" />
        )}
      </svg>
    </div>
  );
}
