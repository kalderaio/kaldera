import { useEffect, useId, useRef, useState } from "react";

export type EpochTone = "current" | "added" | "removed" | "changed" | "closed";
export type EpochBar = { start: number | null; end: number | null; tone: EpochTone; title: string };
export type EpochLane = { key: string; label: string; group?: string; bars: EpochBar[] };

const FILL: Record<EpochTone, string> = {
  current: "var(--c-accent)",
  closed: "var(--c-fg-muted)",
  added: "var(--c-ok)",
  removed: "var(--c-bad)",
  changed: "var(--c-warn)",
};

/**
 * Stream epochs on a calendar axis, one lane per stream, grouped under their station. An open epoch runs to the
 * right edge; a removed epoch is outlined and hatched. A visually hidden list gives every epoch in words.
 */
export function EpochTimeline({
  label,
  lanes,
  now = Date.now(),
  legend,
  range,
}: {
  label: string;
  lanes: EpochLane[];
  now?: number;
  legend?: { tone: EpochTone; text: string }[];
  /** A shared axis, so timelines side by side line up. */
  range?: [number, number];
}) {
  const id = useId().replace(/:/g, "");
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
  const [from, to] = range ?? epochRange(lanes, now);
  const LABEL = Math.min(200, Math.round(W * 0.38));
  const maxChars = Math.floor((LABEL - 12) / 7);
  const ROW = 24;
  const GROUP = 22;
  let y = 0;
  const rows: { lane: EpochLane; y: number; header?: string }[] = [];
  let last: string | undefined;
  for (const lane of lanes) {
    if (lane.group !== undefined && lane.group !== last) {
      rows.push({ lane, y, header: lane.group });
      y += GROUP;
      last = lane.group;
    }
    rows.push({ lane, y });
    y += ROW;
  }
  const H = y + 26;
  const x = (t: number) => LABEL + ((Math.max(from, Math.min(to, t)) - from) / (to - from)) * (W - LABEL - 8);
  const y0 = new Date(from).getUTCFullYear() + 1;
  const y1 = new Date(to).getUTCFullYear();
  const step = Math.max(1, Math.ceil((y1 - y0 + 1) / Math.max(2, Math.floor((W - LABEL) / 90))));
  const years: number[] = [];
  for (let yr = y0; yr <= y1; yr += step) years.push(yr);
  const day = (t: number | null) => (t === null ? "…" : new Date(t).toISOString().slice(0, 10));
  return (
    <figure ref={box} className="m-0">
      <svg role="img" aria-label={label} aria-describedby={`${id}-list`} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        <defs>
          <pattern id={`${id}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--c-bad)" strokeWidth="2" />
          </pattern>
        </defs>
        {years.map((yr) => (
          <line key={yr} x1={x(Date.UTC(yr, 0, 1))} x2={x(Date.UTC(yr, 0, 1))} y1={0} y2={H - 22} stroke="var(--c-line)" strokeDasharray="2 3" />
        ))}
        <line x1={x(now)} x2={x(now)} y1={0} y2={H - 22} stroke="var(--c-fg-muted)" />
        {rows.map((r, i) =>
          r.header !== undefined ? (
            <text key={`h${i}`} x={0} y={r.y + 16} className="fill-fg text-[12px] font-semibold">
              {r.header}
            </text>
          ) : (
            <g key={r.lane.key}>
              <text x={12} y={r.y + 16} className="fill-fg-muted text-[12px]">
                {r.lane.label.length > maxChars ? `${r.lane.label.slice(0, maxChars - 1)}…` : r.lane.label}
              </text>
              <rect x={LABEL} y={r.y + 5} width={W - LABEL - 8} height={14} rx={3} className="fill-surface-2" />
              {r.lane.bars.map((b, k) => {
                const x1 = x(b.start ?? from);
                const x2 = x(b.end ?? to);
                const w = Math.max(3, x2 - x1);
                return b.tone === "removed" ? (
                  <g key={k}>
                    <rect x={x1} y={r.y + 5} width={w} height={14} rx={3} fill={`url(#${id}-hatch)`} stroke={FILL.removed} strokeWidth={1.5}>
                      <title>{b.title}</title>
                    </rect>
                  </g>
                ) : (
                  <rect key={k} x={x1} y={r.y + 5} width={w} height={14} rx={3} fill={FILL[b.tone]} opacity={b.tone === "current" || b.tone === "closed" ? 0.7 : 1}>
                    <title>{b.title}</title>
                  </rect>
                );
              })}
            </g>
          ),
        )}
        {years.map((yr) => (
          <text key={`t${yr}`} x={x(Date.UTC(yr, 0, 1))} y={H - 6} textAnchor="middle" className="fill-fg-muted text-[12px]">
            {yr}
          </text>
        ))}
      </svg>
      {legend && (
        <div className="mt-2">
          <EpochLegend items={legend} />
        </div>
      )}
      <ul id={`${id}-list`} className="sr-only">
        {lanes.flatMap((lane) => lane.bars.map((b, k) => <li key={`${lane.key}-${k}`}>{`${lane.label}: ${b.title} (${day(b.start)} – ${day(b.end)})`}</li>))}
      </ul>
    </figure>
  );
}

/** The axis that holds every epoch of the lanes, with a margin either side. */
export function epochRange(lanes: EpochLane[], now = Date.now()): [number, number] {
  const starts = lanes.flatMap((l) => l.bars.map((b) => b.start).filter((s): s is number => s !== null));
  const ends = lanes.flatMap((l) => l.bars.map((b) => b.end).filter((s): s is number => s !== null));
  const year = 365.25 * 86_400_000;
  return [Math.min(now - year, ...starts) - year / 4, Math.max(now, ...ends) + year / 4];
}

export function EpochLegend({ items }: { items: { tone: EpochTone; text: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-4 text-xs text-fg-muted">
      {items.map((l) => (
        <li key={l.tone} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-5 rounded-sm" style={{ background: FILL[l.tone], opacity: l.tone === "current" ? 0.7 : 1 }} />
          {l.text}
        </li>
      ))}
    </ul>
  );
}
