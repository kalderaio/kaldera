/** Each volcano's aviation colour code over time, one lane per volcano, with a tick for every notice sent. */
import { Link } from "react-router";
import type { CodeOrNil } from "../model/vona";
import { fmt, useAT } from "../text";
import { CODE_COLOR, useCodeName } from "./codes";

export type CodeLane = {
  key: string;
  label: string;
  history: { code: CodeOrNil; since: string }[];
  ticks?: { at: string; id: string; label: string; test?: boolean }[];
};

export function CodeTimeline({ lanes, from, to, compact, linkTo }: { lanes: CodeLane[]; from: number; to: number; compact?: boolean; linkTo?: (id: string) => string }) {
  const t = useAT();
  const name = useCodeName();
  const span = Math.max(1, to - from);
  const x = (ms: number) => `${Math.min(100, Math.max(0, ((ms - from) / span) * 100))}%`;
  const ticks = compact ? [] : axisTicks(from, to);
  return (
    <div className="min-w-0">
      {lanes.map((lane) => {
        const segs = lane.history
          .map((h, i) => ({ code: h.code, start: Date.parse(h.since), end: i + 1 < lane.history.length ? Date.parse(lane.history[i + 1]!.since) : to }))
          .filter((s) => s.end > from);
        const summary = segs.map((s) => t("timelineSegment", { code: name(s.code), date: fmt.date(Math.max(s.start, from)) })).join("; ");
        return (
          <div key={lane.key} className={compact ? "" : "mb-3 grid grid-cols-1 items-center gap-1 sm:grid-cols-[8rem_1fr] sm:gap-3"}>
            {!compact && <div className="truncate text-sm font-medium text-fg">{lane.label}</div>}
            <div className="relative">
              <div role="img" aria-label={t("timelineLabel", { volcano: lane.label, summary: summary || t("timelineNone") })} className={`relative w-full overflow-hidden rounded bg-surface-2 ${compact ? "h-2.5" : "h-6"}`}>
                {segs.map((s, i) => (
                  <span key={i} className="absolute inset-y-0" style={{ left: x(Math.max(s.start, from)), width: `calc(${x(s.end)} - ${x(Math.max(s.start, from))})`, background: CODE_COLOR[s.code] }} />
                ))}
              </div>
              {!compact && lane.ticks && (
                <div className="relative h-3">
                  {lane.ticks
                    .filter((k) => Date.parse(k.at) >= from)
                    .map((k) =>
                      linkTo ? (
                        <Link key={k.id} to={linkTo(k.id)} title={k.label} aria-label={k.label} className={`absolute top-0.5 -ml-1 size-2 rounded-full focus-visible:outline-2 focus-visible:outline-accent ${k.test ? "border border-fg-muted" : "bg-fg-muted"}`} style={{ left: x(Date.parse(k.at)) }} />
                      ) : (
                        <span key={k.id} aria-hidden className="absolute top-0.5 -ml-1 size-2 rounded-full bg-fg-muted" style={{ left: x(Date.parse(k.at)) }} />
                      ),
                    )}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {!compact && (
        <div aria-hidden className="grid grid-cols-1 sm:grid-cols-[8rem_1fr] sm:gap-3">
          <span className="hidden sm:block" />
          <div className="relative h-4 text-xs text-fg-muted">
            {ticks.map((tk, i) => (
              <span key={tk} className={`absolute ${i === 0 ? "" : "-translate-x-1/2"}`} style={{ left: x(tk) }}>
                {fmt.date(tk)}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function axisTicks(from: number, to: number): number[] {
  const n = 4;
  return Array.from({ length: n }, (_, i) => from + ((to - from) * i) / n);
}
