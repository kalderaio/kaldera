import { useEffect, useId, useRef, useState } from "react";
import { format } from "@openkaldera/i18n";
import { freshnessLabel, shortDuration, type Freshness } from "../freshness";
import { uiMessages } from "../messages";
import { FRESHNESS_COLOR } from "./status";

export type TimelineSegment = { start: number; end: number | null; status: Freshness; label: string };
export type TimelineLane = { key: string; label: string; segments: TimelineSegment[] };

/**
 * State over time, one lane per subject (a condition, a station, an incident). Segments are coloured by state
 * and hatched when not ok, the axis reads in relative time ("15 min ago … now"), and a visually hidden list
 * gives every segment in words. Times are milliseconds since the epoch.
 */
export function Timeline({ label, lanes, from, to = Date.now() }: { label: string; lanes: TimelineLane[]; from: number; to?: number }) {
  const id = useId();
  // The drawing is as wide as its box, so 12 px text stays 12 px in a narrow column.
  const box = useRef<HTMLElement>(null);
  const [W, setW] = useState(900);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const w = Math.floor(e[0]?.contentRect.width ?? 0);
      if (w > 200) setW(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const LABEL = Math.min(180, Math.round(W * 0.34));
  const maxChars = Math.floor((LABEL - 8) / 6.4);
  const ROW = 26;
  const H = lanes.length * ROW + 24;
  const x = (t: number) => LABEL + ((Math.max(from, Math.min(to, t)) - from) / (to - from || 1)) * (W - LABEL - 8);
  // About one label per 120 px of axis, so labels never collide.
  const ticks = (W - LABEL < 480 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((f) => from + f * (to - from));
  const pattern = `${id}-hatch`.replace(/:/g, "");
  return (
    <figure ref={box} className="m-0">
      <svg role="img" aria-label={label} aria-describedby={`${id}-list`} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        <defs>
          <pattern id={pattern} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--c-surface)" strokeWidth="2" />
          </pattern>
        </defs>
        {lanes.map((lane, i) => (
          <g key={lane.key}>
            <text x={0} y={i * ROW + 17} className="fill-fg text-[12px]">
              {lane.label.length > maxChars ? `${lane.label.slice(0, maxChars - 1)}…` : lane.label}
            </text>
            <rect x={LABEL} y={i * ROW + 5} width={W - LABEL - 8} height={16} rx={3} className="fill-surface-2" />
            {lane.segments.map((s, k) => {
              const x1 = x(s.start);
              const x2 = x(s.end ?? to);
              return (
                <g key={k}>
                  <rect x={x1} y={i * ROW + 5} width={Math.max(2, x2 - x1)} height={16} rx={3} fill={FRESHNESS_COLOR[s.status]} opacity={s.status === "ok" ? 0.55 : 1}>
                    <title>{s.label}</title>
                  </rect>
                  {s.status !== "ok" && <rect x={x1} y={i * ROW + 5} width={Math.max(2, x2 - x1)} height={16} rx={3} fill={`url(#${pattern})`} opacity={0.5} />}
                </g>
              );
            })}
          </g>
        ))}
        {ticks.map((t, i) => (
          <text key={i} x={x(t)} y={H - 4} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"} className="fill-fg-muted text-[12px]">
            {i === ticks.length - 1 ? format(uiMessages, "timelineNow") : format(uiMessages, "timelineAgo", { time: shortDuration((to - t) / 1000) })}
          </text>
        ))}
      </svg>
      <ul id={`${id}-list`} className="sr-only">
        {lanes.flatMap((lane) =>
          lane.segments.map((s, k) => (
            <li key={`${lane.key}-${k}`}>{`${lane.label}: ${freshnessLabel(s.status)}, ${s.label}`}</li>
          )),
        )}
      </ul>
    </figure>
  );
}
