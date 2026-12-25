import type { ReactNode } from "react";
import { tickLabel, timeTicks, useWidth } from "../shared/frame";

export type Lane = {
  id: string;
  label: string;
  height: number;
  /** Draws the lane: x maps seconds since the epoch to pixels, w is the lane's width. */
  draw: (x: (t: number) => number, w: number, h: number) => ReactNode;
  aria: string;
};

const LEFT = 92;

/** Lanes that share one UTC time axis, stacked, each with its label at the left. */
export function TimePanels({ t0, t1, lanes, marks = [] }: { t0: number; t1: number; lanes: Lane[]; marks?: { t: number; color: string }[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const w = Math.max(160, width - LEFT);
  const x = (t: number) => ((t - t0) / Math.max(t1 - t0, 1)) * w;
  const ticks = timeTicks(t0, t1, Math.max(2, Math.floor(w / 110)));
  return (
    <div ref={ref} className="flex min-w-0 flex-col">
      {lanes.map((l) => (
        <div key={l.id} className="flex border-b border-line/60 last:border-b-0">
          <div style={{ width: LEFT }} className="shrink-0 py-1 pe-2 text-xs text-fg-muted">
            {l.label}
          </div>
          <svg width={w} height={l.height} role="img" aria-label={l.aria} className="block shrink-0 overflow-visible">
            {ticks.map((v) => (
              <line key={v} x1={x(v)} x2={x(v)} y1={0} y2={l.height} stroke="var(--c-line)" strokeWidth={0.5} />
            ))}
            {marks.map((m, i) => (
              <line key={i} x1={x(m.t)} x2={x(m.t)} y1={0} y2={l.height} stroke={m.color} strokeWidth={1} opacity={0.6} />
            ))}
            {l.draw(x, w, l.height)}
          </svg>
        </div>
      ))}
      <div className="flex" aria-hidden>
        <div style={{ width: LEFT }} className="shrink-0" />
        <svg width={w} height={18} className="block overflow-visible">
          {ticks.map((v) => (
            <text key={v} x={x(v)} y={13} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
              {tickLabel(v, t1 - t0)}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** A min/max envelope (one point per pixel or so) as a filled band. */
export function envelopePath(t: Float64Array | number[], lo: ArrayLike<number>, hi: ArrayLike<number>, x: (t: number) => number, y: (v: number) => number): string {
  const n = t.length;
  if (!n) return "";
  let top = "";
  let bot = "";
  for (let i = 0; i < n; i++) {
    top += `${i ? "L" : "M"}${x(t[i]!).toFixed(1)},${y(hi[i]!).toFixed(1)}`;
  }
  for (let i = n - 1; i >= 0; i--) bot += `L${x(t[i]!).toFixed(1)},${y(lo[i]!).toFixed(1)}`;
  return `${top}${bot}Z`;
}
