/** Shared by the hypocentre figures: events in km around the summit, plot margins, a width hook, an event's mark. */
import { useEffect, useRef, useState } from "react";
import { type Hypocenter, type OriginKind } from "../api";
import { ageOpacity } from "./geometry";
import { localTime } from "../shared/util";

/** `key` is unique per origin; `id` is the event's, shared by its absolute and relocated marks. */
export type Placed = Hypocenter & { key: string; x: number; y: number; t: number; color: string; name: string; kind: OriginKind; desc: string };

export function useWidth(min = 240): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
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

export type Common = {
  placed: Placed[];
  hover: string | null;
  setHover: (id: string | null) => void;
  open: (id: string) => void;
  tz: string;
  start: number;
  end: number;
  label: string;
  /** Compare mode: absolute marks are rings, relocated ones dots, and each pair is joined. */
  compare: boolean;
  links: [Placed, Placed][];
  axes: { east: string; north: string; depth: string; distance: string; summit: string; km: (n: string) => string };
};

/** One event's mark; the hovered one is ringed, and its details are in the title (and the table). */
export function Dot({ p, cx, cy, r, c }: { p: Placed; cx: number; cy: number; r: number; c: Common }) {
  const on = c.hover === p.id;
  const ring = c.compare && p.kind !== "relocated";
  return (
    <circle
      cx={cx}
      cy={cy}
      r={on ? r + 2 : r}
      fill={ring ? "none" : p.color}
      fillOpacity={ageOpacity(p.t, c.start, c.end)}
      stroke={on ? "var(--c-fg)" : ring ? p.color : "var(--c-surface)"}
      strokeOpacity={ring && !on ? Math.max(0.5, ageOpacity(p.t, c.start, c.end)) : 1}
      strokeWidth={on ? 2 : ring ? 1.5 : 0.75}
      className="cursor-pointer"
      onMouseEnter={() => c.setHover(p.id)}
      onMouseLeave={() => c.setHover(null)}
      onClick={() => c.open(p.id)}
    >
      <title>{`${localTime(p.t, c.tz)} · ${p.type} · ${c.axes.km(p.depth_km.toFixed(2))}${p.magnitude !== null ? ` · M ${p.magnitude.toFixed(1)}` : ""}${p.desc ? `\n${p.desc}` : ""}`}</title>
    </circle>
  );
}

/** Thin lines from each event's absolute position to its relocated one, under the marks. */
export function Links({ c, at }: { c: Common; at: (p: Placed) => [number, number] }) {
  if (!c.links.length) return null;
  return (
    <g aria-hidden>
      {c.links.map(([a, r]) => {
        const [x1, y1] = at(a);
        const [x2, y2] = at(r);
        const on = c.hover === a.id;
        return <line key={a.key} x1={x1} y1={y1} x2={x2} y2={y2} stroke={on ? "var(--c-fg)" : "var(--c-fg-muted)"} strokeOpacity={on ? 1 : 0.55} strokeWidth={on ? 1.5 : 0.75} />;
      })}
    </g>
  );
}

export const M = { l: 44, r: 14, t: 14, b: 30 };
/** Depth charts: room above the plot so the axis title sits clear of the top depth label. */
export const DEPTH_M = { ...M, t: 28 };
export const DEPTH_TITLE_Y = 12;
