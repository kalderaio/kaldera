/**
 * The corrected trace as min/max columns with its unit on the axis, and the signal and noise windows over it:
 * drag a window or an edge, or focus one and use the arrow keys.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { WorkbenchTrace } from "../engine/workbench";
import { formatInstant } from "../time";
import { linearTicks, prefixFor, scaledUnit } from "./units";
import { useWidth } from "./useWidth";

export type Win = [number, number];

const M = { top: 6, right: 8, bottom: 22, left: 52 };
const MIN_MS = 200;

type Drag = { which: "signal" | "noise"; part: "move" | "start" | "end"; x0: number; w0: Win };

export function TraceStrip({
  trace,
  t0,
  t1,
  signal,
  noise,
  onSignal,
  onNoise,
  timeZone,
  height,
  label,
  signalLabel,
  noiseLabel,
  signalShort,
  noiseShort,
  windowText,
  countsLabel,
}: {
  trace: WorkbenchTrace | null;
  t0: number;
  t1: number;
  signal: Win;
  noise: Win | null;
  onSignal: (w: Win) => void;
  onNoise: (w: Win) => void;
  timeZone: string;
  height: number;
  label: string;
  signalLabel: string;
  noiseLabel: string;
  signalShort: string;
  noiseShort: string;
  windowText: (w: Win) => string;
  countsLabel: string;
}) {
  const [wrap, width] = useWidth<HTMLDivElement>(320);
  const [drag, setDrag] = useState<Drag | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const iw = Math.max(40, width - M.left - M.right);
  const ih = Math.max(20, height - M.top - M.bottom);
  const span = t1 - t0 || 1;
  const tx = (t: number) => M.left + ((t - t0) / span) * iw;
  const ok = trace?.status === "ok" ? trace : null;
  const peak = ok?.peak || 1;
  const [f, p] = ok && ok.unit !== "counts" && ok.unit !== "mm" ? prefixFor(peak) : [1, ""];
  const ty = (v: number) => M.top + ih / 2 - (v / peak) * (ih / 2) * 0.92;
  const ticks = linearTicks(-peak / f, peak / f, 2).filter((v) => Math.abs(v * f) <= peak);
  const tticks = linearTicks(0, span / 1000, Math.max(2, Math.floor(iw / 90))).map((s) => t0 + s * 1000);
  const unitText = ok ? (ok.unit === "counts" ? countsLabel : scaledUnit(ok.unit, p)) : "";

  let d = "";
  if (ok) {
    const n = ok.min.length;
    for (let i = 0; i < n; i++) {
      const lo = ok.min[i]!;
      const hi = ok.max[i]!;
      if (Number.isNaN(lo)) continue;
      const x = M.left + ((i + 0.5) / n) * iw;
      d += `M${x.toFixed(1)},${ty(hi).toFixed(1)}L${x.toFixed(1)},${(ty(lo) + 0.5).toFixed(1)}`;
    }
  }

  const clampWin = (w: Win): Win => {
    let [a, b] = w;
    const len = b - a;
    if (a < t0) [a, b] = [t0, t0 + len];
    if (b > t1) [a, b] = [t1 - len, t1];
    return [Math.max(t0, a), Math.min(t1, b)];
  };
  const set = (which: "signal" | "noise", w: Win) => (which === "signal" ? onSignal : onNoise)(clampWin(w));
  const timeAt = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect();
    return t0 + ((clientX - r.left - M.left) / iw) * span;
  };
  const start = (which: "signal" | "noise", part: Drag["part"], w: Win) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDrag({ which, part, x0: timeAt(e.clientX), w0: w });
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag) return;
    const t = timeAt(e.clientX);
    const [a, b] = drag.w0;
    if (drag.part === "move") set(drag.which, [a + t - drag.x0, b + t - drag.x0]);
    else if (drag.part === "start") set(drag.which, [Math.min(t, b - MIN_MS), b]);
    else set(drag.which, [a, Math.max(t, a + MIN_MS)]);
  };
  const key = (which: "signal" | "noise", w: Win) => (e: KeyboardEvent) => {
    const step = (w[1] - w[0]) * 0.1 || 1000;
    const [a, b] = w;
    if (e.key === "ArrowRight") set(which, e.shiftKey ? [a, b + step] : [a + step, b + step]);
    else if (e.key === "ArrowLeft") set(which, e.shiftKey ? [a, Math.max(a + MIN_MS, b - step)] : [a - step, b - step]);
    else return;
    e.preventDefault();
  };

  const win = (which: "signal" | "noise", w: Win, name: string, short: string) => {
    const x0 = tx(w[0]);
    const x1 = tx(w[1]);
    const sig = which === "signal";
    return (
      <g key={which}>
        <rect
          role="slider"
          tabIndex={0}
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={Math.round(span / 1000)}
          aria-valuenow={Math.round((w[0] - t0) / 1000)}
          aria-valuetext={windowText(w)}
          x={x0}
          y={M.top}
          width={Math.max(2, x1 - x0)}
          height={ih}
          fill={sig ? "var(--c-accent)" : "var(--c-fg-subtle)"}
          fillOpacity={sig ? 0.14 : 0.16}
          stroke={sig ? "var(--c-accent)" : "var(--c-fg-subtle)"}
          strokeDasharray={sig ? undefined : "4 3"}
          className="cursor-move outline-none focus-visible:stroke-[3px]"
          onPointerDown={start(which, "move", w)}
          onKeyDown={key(which, w)}
        />
        {(["start", "end"] as const).map((part) => (
          <rect key={part} x={(part === "start" ? x0 : x1) - 4} y={M.top} width={8} height={ih} fill="transparent" className="cursor-ew-resize" onPointerDown={start(which, part, w)} aria-hidden />
        ))}
        <text x={x0 + 4} y={M.top + 13} fontSize={12} fontWeight={600} fill={sig ? "var(--c-accent)" : "var(--c-fg-muted)"} pointerEvents="none">
          {[name, short].find((n) => x1 - x0 - 8 >= n.length * 7) ?? ""}
        </text>
      </g>
    );
  };

  return (
    <div ref={wrap} className="w-full">
      <svg
        ref={svg}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block touch-none select-none"
        onPointerMove={move}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
      >
        <title>{label}</title>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={M.left + iw} y1={ty(v * f)} y2={ty(v * f)} stroke="var(--c-line)" />
            <text x={M.left - 4} y={ty(v * f) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
              {Number(v.toPrecision(3))}
            </text>
          </g>
        ))}
        <text x={4} y={M.top + 12} fontSize={12} fill="var(--c-fg-muted)">
          {unitText}
        </text>
        {tticks.map((t) => (
          <text key={t} x={tx(t)} y={height - 6} textAnchor={tx(t) > width - 24 ? "end" : tx(t) < M.left + 24 ? "start" : "middle"} fontSize={12} fill="var(--c-fg-muted)">
            {formatInstant(t, timeZone, false).slice(11)}
          </text>
        ))}
        <rect x={M.left} y={M.top} width={iw} height={ih} fill="none" stroke="var(--c-line)" />
        <path d={d} stroke="var(--c-fg)" strokeWidth={1} fill="none" />
        {noise && win("noise", noise, noiseLabel, noiseShort)}
        {win("signal", signal, signalLabel, signalShort)}
      </svg>
    </div>
  );
}
