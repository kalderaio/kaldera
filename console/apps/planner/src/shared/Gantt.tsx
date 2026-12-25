import { clsx } from "clsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, type LinkProps } from "react-router";
import { addDays, daysBetween, parseDay, type Day } from "../model/dates";
import { AvatarStack } from "./bits";
import { TaskLink } from "./taskActions";
import { fmt, usePT } from "./text";

export type GanttTone = "muted" | "info" | "accent" | "ok" | "warn" | "bad";
export type GanttRow = {
  id: string;
  label: string;
  sublabel?: string;
  people?: string[];
  from: Day;
  to: Day;
  tone: GanttTone;
  /** A share done, drawn inside the bar. */
  progress?: number;
  milestone?: boolean;
  href: string;
  /** The bar is this task: it opens beside the page. */
  taskId?: string;
  deps?: string[];
  critical?: boolean;
  baseline?: { from: Day; to: Day } | null;
  /** What the bar says to a screen reader beyond its title and dates. */
  status: string;
};

const TONE: Record<GanttTone, { bar: string; fill: string }> = {
  muted: { bar: "bg-surface-2 border border-dashed border-fg-subtle/60", fill: "bg-fg-subtle/30" },
  info: { bar: "bg-info-soft border border-info/40", fill: "bg-info/70" },
  accent: { bar: "bg-accent-soft border border-accent/40", fill: "bg-accent/80" },
  ok: { bar: "bg-ok-soft border border-ok/40", fill: "bg-ok/70" },
  warn: { bar: "bg-warn-soft border border-warn/40", fill: "bg-warn/70" },
  bad: { bar: "bg-bad-soft border border-bad/50", fill: "bg-bad/70" },
};

const ROW = 36;
const HEAD = 36;
export const GANTT_ZOOMS = ["day", "week", "month"] as const;
export type GanttZoom = (typeof GANTT_ZOOMS)[number];
const DAY_WIDTH: Record<GanttZoom, number> = { day: 28, week: 14, month: 5 };

/**
 * Bars on a day axis with dependency arrows, the critical path, baselines and a line for today. The bars are links
 * named with their dates; the drawing around them is decoration. The dates and the names stay in view while it
 * scrolls. Without `zoom` the whole range fits the width where it can. The height is its parent's with `fill`, else
 * up to most of the window.
 */
export function Gantt({ rows, range, todayDay, label, zoom, fill }: { rows: GanttRow[]; range: { from: Day; to: Day }; todayDay: Day; label: string; zoom?: GanttZoom; fill?: boolean }) {
  const t = usePT();
  const days = daysBetween(range.from, range.to) + 1;
  const scroller = useRef<HTMLElement>(null);
  const names = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || zoom) return;
    const measure = () => setRoom(el.clientWidth - (names.current?.offsetWidth ?? 0));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [zoom]);
  const dayW = zoom ? DAY_WIDTH[zoom] : room > 0 ? Math.min(40, Math.max(5, room / days)) : 14;
  const width = days * dayW;
  const x = (d: Day) => daysBetween(range.from, d) * dayW;
  const index = new Map(rows.map((r, i) => [r.id, i]));
  const ticks: { day: Day; major: boolean }[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const first = d.endsWith("-01");
    const monday = parseDay(d).getDay() === 1;
    const crowded = dayW < 22 && monday && Number(d.slice(8)) <= 3 && !first;
    if (dayW >= 22 || first || (dayW >= 5 && monday && !crowded)) ticks.push({ day: d, major: first || d === range.from });
  }
  const height = HEAD + rows.length * ROW;
  const todayX = todayDay >= range.from && todayDay <= range.to ? x(todayDay) + dayW / 2 : null;
  // Open on today, with a little of the past in view.
  useEffect(() => {
    const el = scroller.current;
    if (el && todayX !== null) el.scrollLeft = Math.max(0, todayX - (el.clientWidth - (names.current?.offsetWidth ?? 0)) / 3);
  }, [todayX]);

  return (
    <figure ref={scroller} aria-label={label} className={clsx("relative m-0 flex min-w-0 overflow-auto [scrollbar-width:thin] [scroll-padding:2.5rem_1rem_1rem_9.5rem] sm:[scroll-padding-inline-start:16.5rem]", fill ? "max-lg:max-h-[75dvh] lg:min-h-0 lg:flex-1" : "max-h-[70dvh]")}>
      <ul ref={names} className="sticky start-0 z-[5] h-fit w-36 shrink-0 border-e border-line bg-surface sm:w-64" aria-hidden>
        <li className="sticky top-0 z-[1] border-b border-line bg-surface" style={{ height: HEAD }} />
        {rows.map((r) => (
          <li key={r.id} title={r.label} className="flex items-center gap-2 border-b border-line/60 px-3" style={{ height: ROW }}>
            <span className="flex min-w-0 flex-1 flex-col [&>span]:leading-4">
              <span className={clsx("text-sm text-fg", r.sublabel ? "truncate" : "line-clamp-2", r.critical && "font-semibold")}>{r.label}</span>
              {r.sublabel && <span className="truncate text-xs text-fg-muted">{r.sublabel}</span>}
            </span>
            {!!r.people?.length && <span className="hidden shrink-0 sm:block"><AvatarStack emails={r.people} size="xs" max={2} /></span>}
          </li>
        ))}
      </ul>
      <div className="shrink-0">
        <div className="relative" style={{ width, height }}>
          <div aria-hidden className="sticky top-0 z-[4] border-b border-line bg-surface" style={{ height: HEAD }}>
            {ticks.map((tk) => (
              <span key={tk.day} className="absolute top-0 h-full border-s border-line/70" style={{ left: x(tk.day) }}>
                {tk.major && <span className="absolute start-1 top-1 whitespace-nowrap text-xs font-medium text-fg-muted">{fmt.monthShort(tk.day)}</span>}
                {dayW >= 14 && <span className="absolute bottom-1 start-1 text-xs tabular-nums text-fg-subtle">{Number(tk.day.slice(8))}</span>}
              </span>
            ))}
            {todayX !== null && <span className="absolute top-0 -translate-x-1/2 whitespace-nowrap rounded bg-bad px-1 text-xs font-medium text-bad-fg" style={{ left: todayX }}>{t("todayShort")}</span>}
          </div>
          {rows.map((_, i) => (
            <div key={i} aria-hidden className="absolute inset-x-0 border-b border-line/60" style={{ top: HEAD + i * ROW, height: ROW }} />
          ))}
          {todayX !== null && (
            <div aria-hidden className="absolute bottom-0 top-0 z-[2] w-0.5 -translate-x-1/2 bg-bad" style={{ left: todayX }}>
            </div>
          )}
          <svg aria-hidden className="pointer-events-none absolute inset-0 z-[1]" width={width} height={height}>
            <defs>
              <marker id="gantt-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0,0 L8,4 L0,8 z" fill="var(--c-fg-muted)" />
              </marker>
              <marker id="gantt-arrow-critical" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0,0 L8,4 L0,8 z" fill="var(--c-bad)" />
              </marker>
            </defs>
            {rows.flatMap((r, i) =>
              (r.deps ?? []).map((d) => {
                const j = index.get(d);
                if (j === undefined) return null;
                const dep = rows[j]!;
                const x1 = x(dep.to) + dayW;
                const y1 = HEAD + j * ROW + ROW / 2;
                const x2 = x(r.from) - 1;
                const y2 = HEAD + i * ROW + ROW / 2;
                const mid = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 10));
                const crit = r.critical && dep.critical;
                return <path key={`${d}-${r.id}`} d={`M${x1},${y1} H${mid} V${y2} H${x2}`} fill="none" stroke={crit ? "var(--c-bad)" : "var(--c-fg-muted)"} strokeWidth={crit ? 1.5 : 1} strokeOpacity={crit ? 0.9 : 0.6} markerEnd={`url(#${crit ? "gantt-arrow-critical" : "gantt-arrow"})`} />;
              }),
            )}
          </svg>
          {rows.map((r, i) => {
            const top = HEAD + i * ROW;
            const left = x(r.from);
            const w = Math.max(dayW, (daysBetween(r.from, r.to) + 1) * dayW);
            const name = t("ganttBar", { title: r.label, from: fmt.day(r.from), to: fmt.day(r.to), status: r.status });
            return (
              <div key={r.id}>
                {r.baseline && (
                  <span aria-hidden title={t("baseline")} className="absolute z-[1] h-1 rounded-full bg-fg-subtle/60" style={{ top: top + ROW - 7, left: x(r.baseline.from), width: Math.max(dayW, (daysBetween(r.baseline.from, r.baseline.to) + 1) * dayW) }} />
                )}
                {r.milestone ? (
                  <Bar row={r} aria-label={name} title={name} className="absolute z-[3] size-4 rotate-45 rounded-sm border-2 border-accent bg-surface hover:bg-accent-soft" style={{ top: top + ROW / 2 - 8, left: left + dayW / 2 - 8 }} />
                ) : (
                  <Bar
                    row={r}
                    aria-label={name}
                    title={name}
                    className={clsx("absolute z-[3] flex items-center overflow-hidden rounded-md text-xs font-medium text-fg hover:brightness-95", TONE[r.tone].bar, r.critical && "ring-2 ring-bad/60")}
                    style={{ top: top + 7, left, width: w, height: ROW - 14 - (r.baseline ? 4 : 0) }}
                  >
                    {r.progress !== undefined && <span aria-hidden className={clsx("absolute inset-y-0 start-0", TONE[r.tone].fill)} style={{ width: `${Math.round(r.progress * 100)}%` }} />}
                    {w > 80 && <span className="relative truncate px-2">{r.label}</span>}
                  </Bar>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </figure>
  );
}

function Bar({ row, ...props }: Omit<LinkProps, "to"> & { row: GanttRow }) {
  return row.taskId ? <TaskLink id={row.taskId} {...props} /> : <Link to={row.href} {...props} />;
}

export function GanttLegend({ items }: { items: { tone: GanttTone | "critical" | "baseline" | "milestone" | "today"; text: string }[] }) {
  const t = usePT();
  return (
    <ul aria-label={t("legend")} className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
      {items.map((i) => (
        <li key={i.text} className="inline-flex items-center gap-1.5">
          {i.tone === "critical" ? (
            <span aria-hidden className="h-2.5 w-5 rounded-sm bg-surface ring-2 ring-bad/60" />
          ) : i.tone === "baseline" ? (
            <span aria-hidden className="h-1 w-5 rounded-full bg-fg-subtle/60" />
          ) : i.tone === "milestone" ? (
            <span aria-hidden className="size-2.5 rotate-45 border-2 border-accent" />
          ) : i.tone === "today" ? (
            <span aria-hidden className="h-3 w-px bg-bad" />
          ) : (
            <span aria-hidden className={clsx("h-2.5 w-5 rounded-sm", TONE[i.tone].bar)} />
          )}
          {i.text}
        </li>
      ))}
    </ul>
  );
}
