import type { ReactNode } from "react";
import { digitsFor, niceTicks, num, tickLabel, timeTicks, useWidth } from "../shared/frame";

export type Lane = {
  id: string;
  label: ReactNode;
  height: number;
  /** Draws the lane: x maps seconds since the epoch to pixels, w and h are the plot's size. */
  draw: (x: (t: number) => number, w: number, h: number) => ReactNode;
  aria: string;
};

const LEFT = 104;
/** The time axis under the lanes. */
const AXIS = 18;
/** Lanes this low hold one line of text and keep their height. */
const TEXT_LANE = 44;

/** The same lanes sharing `height` in proportion to their own heights, the time axis included. */
export function fitLanes(lanes: Lane[], height: number): Lane[] {
  const fixed = lanes.filter((l) => l.height <= TEXT_LANE).reduce((a, l) => a + l.height, 0);
  const rest = lanes.reduce((a, l) => a + l.height, 0) - fixed;
  const k = rest > 0 ? (height - AXIS - lanes.length - fixed) / rest : 1;
  return lanes.map((l) => (l.height <= TEXT_LANE ? l : { ...l, height: Math.max(TEXT_LANE, Math.floor(l.height * k)) }));
}

/** Lanes that share one time axis (in `zone`, else the display zone), stacked, each with its label at the left. */
export function TimeLanes({ t0, t1, lanes, marks = [], minWidth = 200, zone }: { zone?: string; t0: number; t1: number; lanes: Lane[]; marks?: { t: number; color: string }[]; minWidth?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const narrow = width < 520;
  const left = narrow ? 0 : LEFT;
  const w = Math.max(minWidth, width - left);
  const x = (t: number) => ((t - t0) / Math.max(t1 - t0, 1)) * w;
  const ticks = timeTicks(t0, t1, Math.max(2, Math.floor(w / 110)), zone);
  return (
    <div ref={ref} className="flex min-w-0 flex-col">
      {lanes.map((l) => (
        <div key={l.id} className={narrow ? "flex flex-col border-b border-line/60 last:border-b-0" : "flex border-b border-line/60 last:border-b-0"}>
          <div style={narrow ? undefined : { width: LEFT }} className="shrink-0 py-1 pe-2 text-xs text-fg-muted">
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
        {!narrow && <div style={{ width: LEFT }} className="shrink-0" />}
        <svg width={w} height={AXIS} className="block overflow-visible">
          {ticks.map((v) => (
            <text key={v} x={x(v)} y={13} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
              {tickLabel(v, t1 - t0, zone)}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** A y scale over [lo, hi] with round ticks, leaving pad pixels at the top and bottom. */
export function yScale(values: (number | null | undefined)[], h: number, opts: { pad?: number; zero?: boolean } = {}) {
  const pad = opts.pad ?? 6;
  const fin = values.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  let lo = fin.length ? Math.min(...fin) : 0;
  let hi = fin.length ? Math.max(...fin) : 1;
  if (opts.zero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  if (!(hi > lo)) {
    hi = lo + (Math.abs(lo) || 1);
    lo = lo - (opts.zero ? 0 : Math.abs(lo) * 0.1);
  }
  const ticks = niceTicks(lo, hi, h > 80 ? 3 : 2);
  const y0 = Math.min(ticks[0] ?? lo, lo);
  const y1 = Math.max(ticks.at(-1) ?? hi, hi);
  const y = (v: number) => pad + (1 - (v - y0) / (y1 - y0 || 1)) * (h - 2 * pad);
  return { y, ticks: ticks.filter((v) => v >= y0 && v <= y1), y0, y1 };
}

/** Horizontal grid lines with their values at the left edge of the plot. */
export function YTicks({ ticks, y, w, unit }: { ticks: number[]; y: (v: number) => number; w: number; unit?: string }) {
  const d = digitsFor(ticks);
  return (
    <g aria-hidden>
      {ticks.map((v, i) => (
        <g key={v}>
          <line x1={0} x2={w} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeWidth={0.5} />
          <text x={2} y={y(v) - 2} fontSize={12} fill="var(--c-fg-subtle)">
            {num(v, d)}
            {i === ticks.length - 1 && unit ? ` ${unit}` : ""}
          </text>
        </g>
      ))}
    </g>
  );
}

/** A polyline over (t, v), broken where a value is missing. */
export function linePath(ts: number[], vs: (number | null | undefined)[], x: (t: number) => number, y: (v: number) => number): string {
  let d = "";
  let pen = false;
  for (let i = 0; i < ts.length; i++) {
    const v = vs[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${x(ts[i]!).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}

/** A band between lo and hi over t. */
export function bandPath(ts: number[], lo: number[], hi: number[], x: (t: number) => number, y: (v: number) => number): string {
  if (ts.length < 2) return "";
  let top = "";
  let bot = "";
  for (let i = 0; i < ts.length; i++) top += `${i ? "L" : "M"}${x(ts[i]!).toFixed(1)},${y(hi[i]!).toFixed(1)}`;
  for (let i = ts.length - 1; i >= 0; i--) bot += `L${x(ts[i]!).toFixed(1)},${y(lo[i]!).toFixed(1)}`;
  return `${top}${bot}Z`;
}
