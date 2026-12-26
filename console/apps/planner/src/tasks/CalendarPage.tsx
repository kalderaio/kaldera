import { clsx } from "clsx";
import { useMemo, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Plus, Wrench } from "lucide-react";
import { useCurrentApp, useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, errorSummary, FillHeight, IconButton, SegmentedControl } from "@openkaldera/ui";
import { usePatchTask, usePlans, useSchedules } from "../api/client";
import type { Plan, Schedule, Task } from "../api/schemas";
import { addDays, addMonths, isDay, monthGrid, overlaps, weekDays, type Day } from "../model/dates";
import { isOverdue, moveDue } from "../model/tasks";
import { STATUS_ICON, STATUS_TEXT } from "../shared/bits";
import { TaskLink, useTaskActions, useTaskOrder } from "../shared/taskActions";
import { fmt, usePT } from "../shared/text";
import { useParam } from "../shared/useParam";
import { usePermissionsFor } from "../shared/usePlanner";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

export function CalendarPage() {
  return <TaskViews view="calendar">{(v) => <Calendar {...v} />}</TaskViews>;
}

type Layers = { tasks: boolean; plans: boolean; maintenance: boolean };
const PLAN_BAR: Record<Plan["status"], string> = {
  draft: "bg-surface-2 text-fg-muted border border-dashed border-line",
  proposed: "bg-warn-soft text-warn",
  approved: "bg-info-soft text-info",
  in_progress: "bg-accent-soft text-accent",
  done: "bg-ok-soft text-ok",
  cancelled: "bg-surface-2 text-fg-subtle line-through",
};
/** Pixel heights the month uses to work out how many entries fit in a day. */
const ENTRY = 22;
const DAY_HEAD = 30;

function Calendar({ tasks, byId, todayDay }: TaskViewState) {
  const t = usePT();
  const plans = usePlans();
  const schedules = useSchedules();
  const perms = usePermissionsFor();
  const notify = useNotify();
  const patch = usePatchTask();
  const { add } = useTaskActions();
  const [modeParam, setMode] = useParam("cal");
  const [dayParam, setDay] = useParam("day");
  const mode = modeParam === "week" ? "week" : "month";
  const anchor = isDay(dayParam) ? dayParam : todayDay;
  const [layers, setLayers] = useState<Layers>({ tasks: true, plans: true, maintenance: true });
  const days = mode === "month" ? monthGrid(anchor) : weekDays(anchor);
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const step = (n: number) => setDay(mode === "month" ? addMonths(anchor, n) : addDays(anchor, 7 * n));
  const byDay = useMemo(() => {
    const m = new Map<Day, { tasks: Task[]; due: Schedule[] }>();
    const at = (d: Day) => m.get(d) ?? (m.set(d, { tasks: [], due: [] }), m.get(d)!);
    for (const x of tasks) if (x.due) at(x.due).tasks.push(x);
    for (const s of schedules.data ?? []) if (s.next_due) at(s.next_due).due.push(s);
    return m;
  }, [tasks, schedules.data]);
  useTaskOrder(layers.tasks ? days.flatMap((d) => (byDay.get(d)?.tasks ?? []).map((x) => x.id)) : []);
  const spans = layers.plans ? (plans.data ?? []).filter((p) => p.status !== "cancelled").sort((a, b) => a.start.localeCompare(b.start)) : [];
  const title = mode === "month" ? fmt.month(anchor) : t("weekOf", { date: fmt.dayYear(weekDays(anchor)[0]!) });
  const reschedule = (id: string, to: Day) => {
    const task = byId.get(id);
    if (!task || task.due === to) return;
    patch.mutate(
      { id, patch: moveDue(task, to) },
      {
        onSuccess: () => notify({ type: "success", header: t("rescheduled", { title: task.title, date: fmt.day(to) }) }),
        onError: (e) => notify({ type: "error", header: t("moveFailed", { title: task.title }), content: errorSummary(e) }),
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-1 lg:px-4">
        <IconButton icon={ChevronLeft} label={mode === "month" ? t("prevMonth") : t("prevWeek")} onClick={() => step(-1)} />
        <IconButton icon={ChevronRight} label={mode === "month" ? t("nextMonth") : t("nextWeek")} onClick={() => step(1)} />
        <Button size="sm" variant="ghost" onClick={() => setDay("")}>
          {t("todayButton")}
        </Button>
        <h2 aria-live="polite" className="text-sm font-semibold text-fg">
          {title}
        </h2>
        <div className="ms-auto flex flex-wrap items-center gap-x-4 gap-y-1">
          <div role="group" aria-label={t("calendarLayers")} className="flex flex-wrap gap-x-4 gap-y-1">
            {(["tasks", "plans", "maintenance"] as const).map((k) => (
              <Checkbox key={k} checked={layers[k]} onChange={(on) => setLayers((l) => ({ ...l, [k]: on }))}>
                {t(`layer_${k}`)}
              </Checkbox>
            ))}
          </div>
          <SegmentedControl
            label={t("calendarMode")}
            value={mode}
            onChange={(m) => setMode(m === "week" ? "week" : "")}
            options={[
              { value: "month", label: t("mode_month") },
              { value: "week", label: t("mode_week") },
            ]}
          />
        </div>
      </div>
      <FillHeight fallback={weeks.length * 150} className="overflow-x-auto [scrollbar-width:thin]">
        {(height) => (
          <div className="flex min-w-[44rem] flex-col lg:min-h-full">
            <div aria-hidden className="sticky top-0 z-[2] grid h-6 shrink-0 grid-cols-7 items-center border-b border-line bg-surface text-xs font-medium text-fg-muted">
              {weeks[0]!.map((d) => (
                <span key={d} className="px-2">{fmt.weekday(d)}</span>
              ))}
            </div>
            {weeks.map((week) => (
              <Week
                key={week[0]}
                week={week}
                spans={spans}
                byDay={byDay}
                layers={layers}
                todayDay={todayDay}
                monthOf={mode === "month" ? anchor.slice(0, 7) : null}
                height={mode === "month" ? (height - 24) / weeks.length : null}
                onCreate={perms.can("planner.tasks.create") ? (d) => add({ due: d }) : undefined}
                onMove={perms.can("planner.tasks.update") ? reschedule : undefined}
                onOpenWeek={(d) => {
                  setDay(d);
                  setMode("week");
                }}
              />
            ))}
          </div>
        )}
      </FillHeight>
    </div>
  );
}

function Week({ week, spans, byDay, layers, todayDay, monthOf, height, onCreate, onMove, onOpenWeek }: {
  week: Day[];
  spans: Plan[];
  byDay: Map<Day, { tasks: Task[]; due: Schedule[] }>;
  layers: Layers;
  todayDay: Day;
  monthOf: string | null;
  /** The height a week of the month gets; null shows every entry. */
  height: number | null;
  onCreate?: (d: Day) => void;
  onMove?: (id: string, to: Day) => void;
  onOpenWeek: (d: Day) => void;
}) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [over, setOver] = useState<Day | null>(null);
  const first = week[0]!;
  const last = week[6]!;
  const inWeek = spans.filter((p) => overlaps(p.start, p.end, first, last));
  const fits = height === null ? Infinity : Math.max(2, Math.floor((height - DAY_HEAD - inWeek.length * ENTRY) / ENTRY));
  const drop = (d: Day) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    onMove?.(e.dataTransfer.getData("text/plain"), d);
  };
  return (
    <div className="flex flex-1 flex-col border-b border-line last:border-b-0">
      {inWeek.length > 0 && (
        <ul aria-label={t("plansThisWeek")} className="grid shrink-0 grid-cols-7 gap-y-0.5 pt-0.5">
          {inWeek.map((p) => {
            const s = Math.max(0, week.indexOf(p.start < first ? first : p.start));
            const e = week.indexOf(p.end > last ? last : p.end);
            return (
              <li key={p.id} style={{ gridColumn: `${s + 1} / ${e + 2}` }} className="px-0.5">
                <Link to={`${base}/plans/${encodeURIComponent(p.id)}`} title={p.title} className={clsx("block truncate rounded px-2 text-xs font-medium leading-5 hover:underline", PLAN_BAR[p.status], p.start < first && "rounded-s-none", p.end > last && "rounded-e-none")}>
                  {p.title}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid flex-1 grid-cols-7">
        {week.map((d) => {
          const cell = byDay.get(d);
          const items = [...(layers.tasks ? (cell?.tasks ?? []).map((x) => ({ kind: "task" as const, x })) : []), ...(layers.maintenance ? (cell?.due ?? []).map((x) => ({ kind: "due" as const, x })) : [])];
          const shown = items.length > fits ? items.slice(0, fits - 1) : items;
          const isToday = d === todayDay;
          const outside = monthOf !== null && !d.startsWith(monthOf);
          return (
            <section
              key={d}
              aria-label={fmt.weekdayLong(d)}
              onDragOver={onMove ? (e) => (e.preventDefault(), setOver(d)) : undefined}
              onDragLeave={() => setOver((o) => (o === d ? null : o))}
              onDrop={onMove ? drop(d) : undefined}
              className={clsx("group flex min-w-0 flex-col border-e border-line px-1 pb-1 last:border-e-0", height === null ? "min-h-72" : "min-h-20", over === d ? "bg-accent-soft/60" : outside && "bg-surface-2/50")}
            >
              <div className="flex h-7 shrink-0 items-center justify-between">
                <span className={clsx("inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums", isToday ? "bg-accent font-semibold text-accent-fg" : outside ? "text-fg-subtle" : "text-fg-muted")}>{Number(d.slice(8))}</span>
                {onCreate && (
                  <button type="button" onClick={() => onCreate(d)} aria-label={t("addOnDay", { date: fmt.weekdayLong(d) })} className="inline-flex size-6 items-center justify-center rounded text-fg-muted opacity-0 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                    <Plus aria-hidden className="size-3.5" />
                  </button>
                )}
              </div>
              <ul className="flex min-w-0 flex-col">
                {shown.map((it) =>
                  it.kind === "task" ? (
                    <li key={it.x.id} draggable={!!onMove} onDragStart={(e) => (e.dataTransfer.setData("text/plain", it.x.id), (e.dataTransfer.effectAllowed = "move"))}>
                      <TaskChip task={it.x} late={isOverdue(it.x, todayDay)} wrap={height === null} />
                    </li>
                  ) : (
                    <li key={it.x.id}>
                      <Link to={`${base}/maintenance/${encodeURIComponent(it.x.id)}`} title={t("maintenanceDueChip", { station: it.x.station, title: it.x.title })} className="flex items-center gap-1 rounded px-1 text-xs leading-[1.375rem] text-teal hover:bg-teal-soft">
                        <Wrench aria-hidden className="size-3 shrink-0" />
                        <span className="truncate">{t("maintenanceDueChip", { station: it.x.station, title: it.x.title })}</span>
                      </Link>
                    </li>
                  ),
                )}
              </ul>
              {items.length > shown.length && (
                <button type="button" onClick={() => onOpenWeek(d)} aria-label={t("openWeekOf", { count: items.length - shown.length, date: fmt.weekdayLong(d) })} className="rounded px-1 text-start text-xs leading-[1.375rem] text-link hover:underline">
                  {t("moreItems", { count: items.length - shown.length })}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TaskChip({ task, late, wrap }: { task: Task; late: boolean; wrap: boolean }) {
  const { peek } = useTaskActions();
  const Icon = STATUS_ICON[task.status];
  return (
    <TaskLink data-compact id={task.id} title={task.title} draggable={false} className={clsx("flex gap-1 rounded px-1 text-xs hover:bg-surface-2", wrap ? "items-start py-1 leading-4 [&>svg]:mt-0.5" : "items-center leading-[1.375rem]", peek === task.id && "bg-accent-soft ring-1 ring-accent", late ? "text-bad" : task.status === "done" ? "text-fg-muted line-through" : "text-fg")}>
      <Icon aria-hidden className={clsx("size-3 shrink-0", STATUS_TEXT[task.status])} />
      <span className={wrap ? "min-w-0 break-words" : "truncate"}>{task.title}</span>
    </TaskLink>
  );
}
