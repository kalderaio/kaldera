import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight, Plus, Wrench } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Button, Checkbox, IconButton, SegmentedControl } from "@kalderaio/ui";
import { usePlans, useSchedules } from "../api/client";
import type { Plan, Schedule, Task } from "../api/schemas";
import { addDays, addMonths, monthGrid, overlaps, weekDays, type Day } from "../model/dates";
import { isOverdue } from "../model/tasks";
import { STATUS_ICON, STATUS_TEXT } from "../shared/bits";
import { fmt, usePT } from "../shared/text";
import { usePermissionsFor } from "../shared/usePlanner";
import { QuickAddDialog } from "./QuickAdd";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

export function CalendarPage() {
  return <TaskViews view="calendar" grouping={false}>{(v) => <Calendar {...v} />}</TaskViews>;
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

function Calendar({ tasks, todayDay }: TaskViewState) {
  const t = usePT();
  const plans = usePlans();
  const schedules = useSchedules();
  const perms = usePermissionsFor();
  const [mode, setMode] = useState<"month" | "week">("month");
  const [anchor, setAnchor] = useState<Day>(todayDay);
  const [layers, setLayers] = useState<Layers>({ tasks: true, plans: true, maintenance: true });
  const [creating, setCreating] = useState<Day | null>(null);
  const days = mode === "month" ? monthGrid(anchor) : weekDays(anchor);
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const step = (n: number) => setAnchor((a) => (mode === "month" ? addMonths(a, n) : addDays(a, 7 * n)));
  const byDay = useMemo(() => {
    const m = new Map<Day, { tasks: Task[]; due: Schedule[] }>();
    const at = (d: Day) => m.get(d) ?? (m.set(d, { tasks: [], due: [] }), m.get(d)!);
    for (const x of tasks) if (x.due) at(x.due).tasks.push(x);
    for (const s of schedules.data ?? []) if (s.next_due) at(s.next_due).due.push(s);
    return m;
  }, [tasks, schedules.data]);
  const spans = (plans.data ?? []).filter((p) => p.status !== "cancelled").sort((a, b) => a.start.localeCompare(b.start));
  const title = mode === "month" ? fmt.month(anchor) : t("weekOf", { date: fmt.dayYear(weekDays(anchor)[0]!) });

  return (
    <div className="p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <IconButton variant="ghost" icon={ChevronLeft} label={mode === "month" ? t("prevMonth") : t("prevWeek")} onClick={() => step(-1)} />
        <IconButton variant="ghost" icon={ChevronRight} label={mode === "month" ? t("nextMonth") : t("nextWeek")} onClick={() => step(1)} />
        <Button size="sm" variant="ghost" onClick={() => setAnchor(todayDay)}>
          {t("todayButton")}
        </Button>
        <h2 aria-live="polite" className="type-heading ms-1 text-fg">
          {title}
        </h2>
        <SegmentedControl
          className="ms-auto"
          label={t("calendarMode")}
          value={mode}
          onChange={setMode}
          options={[
            { value: "month", label: t("mode_month") },
            { value: "week", label: t("mode_week") },
          ]}
        />
      </div>
      <div role="group" aria-label={t("calendarLayers")} className="mb-3 flex flex-wrap gap-x-5 gap-y-1">
        {(["tasks", "plans", "maintenance"] as const).map((k) => (
          <Checkbox key={k} checked={layers[k]} onChange={(on) => setLayers((l) => ({ ...l, [k]: on }))}>
            {t(`layer_${k}`)}
          </Checkbox>
        ))}
      </div>
      <div className="overflow-x-auto [scrollbar-width:thin]">
        <div className="min-w-[44rem]">
          <div aria-hidden className="grid grid-cols-7 border-b border-line pb-1 text-xs font-medium text-fg-muted">
            {weeks[0]!.map((d) => (
              <span key={d} className="px-2">
                {fmt.weekday(d)}
              </span>
            ))}
          </div>
          {weeks.map((week) => (
            <Week key={week[0]} week={week} spans={layers.plans ? spans : []} byDay={byDay} layers={layers} todayDay={todayDay} monthOf={mode === "month" ? anchor.slice(0, 7) : null} tall={mode === "week"} onCreate={perms.can("planner.tasks.create") ? setCreating : undefined} />
          ))}
        </div>
      </div>
      {creating && <QuickAddDialog defaults={{ due: creating }} onClose={() => setCreating(null)} />}
    </div>
  );
}

function Week({ week, spans, byDay, layers, todayDay, monthOf, tall, onCreate }: { week: Day[]; spans: Plan[]; byDay: Map<Day, { tasks: Task[]; due: Schedule[] }>; layers: Layers; todayDay: Day; monthOf: string | null; tall: boolean; onCreate?: (d: Day) => void }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const first = week[0]!;
  const last = week[6]!;
  const inWeek = spans.filter((p) => overlaps(p.start, p.end, first, last));
  const limit = tall ? 50 : 3;
  return (
    <div className="border-b border-line">
      {inWeek.length > 0 && (
        <ul aria-label={t("plansThisWeek")} className="grid grid-cols-7 gap-y-0.5 pt-1">
          {inWeek.map((p) => {
            const s = Math.max(0, week.indexOf(p.start < first ? first : p.start));
            const e = week.indexOf(p.end > last ? last : p.end);
            return (
              <li key={p.id} style={{ gridColumn: `${s + 1} / ${e + 2}` }} className="px-0.5">
                <Link to={`${base}/plans/${encodeURIComponent(p.id)}`} className={clsx("block truncate rounded px-2 py-0.5 text-xs font-medium hover:underline", PLAN_BAR[p.status], p.start < first && "rounded-s-none", p.end > last && "rounded-e-none")}>
                  {p.title}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid grid-cols-7">
        {week.map((d) => {
          const cell = byDay.get(d);
          const items = [...(layers.tasks ? (cell?.tasks ?? []).map((x) => ({ kind: "task" as const, x })) : []), ...(layers.maintenance ? (cell?.due ?? []).map((x) => ({ kind: "due" as const, x })) : [])];
          const isToday = d === todayDay;
          const outside = monthOf !== null && !d.startsWith(monthOf);
          return (
            <section key={d} aria-label={fmt.weekdayLong(d)} className={clsx("group flex flex-col gap-1 border-e border-line p-1.5 last:border-e-0", tall ? "min-h-72" : "min-h-28", outside && "bg-surface-2/40")}>
              <div className="flex items-center justify-between">
                <span className={clsx("inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums", isToday ? "bg-accent font-semibold text-accent-fg" : outside ? "text-fg-subtle" : "text-fg-muted")}>{Number(d.slice(8))}</span>
                {onCreate && (
                  <button type="button" onClick={() => onCreate(d)} aria-label={t("addOnDay", { date: fmt.weekdayLong(d) })} className="rounded p-0.5 text-fg-subtle opacity-0 hover:bg-surface-2 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                    <Plus aria-hidden className="size-3.5" />
                  </button>
                )}
              </div>
              <ul className="flex flex-col gap-0.5">
                {items.slice(0, limit).map((it) =>
                  it.kind === "task" ? (
                    <li key={it.x.id}>
                      <TaskChip task={it.x} late={isOverdue(it.x, todayDay)} />
                    </li>
                  ) : (
                    <li key={it.x.id}>
                      <Link to={`${base}/maintenance/${encodeURIComponent(it.x.id)}`} className="flex items-center gap-1 truncate rounded px-1 py-0.5 text-xs text-teal hover:bg-teal-soft">
                        <Wrench aria-hidden className="size-3 shrink-0" />
                        <span className="truncate">{t("maintenanceDueChip", { station: it.x.station, title: it.x.title })}</span>
                      </Link>
                    </li>
                  ),
                )}
              </ul>
              {items.length > limit && <span className="px-1 text-xs text-fg-muted">{t("moreItems", { count: items.length - limit })}</span>}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TaskChip({ task, late }: { task: Task; late: boolean }) {
  const base = useCurrentApp()?.basePath ?? "/planner";
  const Icon = STATUS_ICON[task.status];
  return (
    <Link to={`${base}/tasks/${encodeURIComponent(task.id)}`} className={clsx("flex items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-surface-2", late ? "text-bad" : task.status === "done" ? "text-fg-subtle line-through" : "text-fg")}>
      <Icon aria-hidden className={clsx("size-3 shrink-0", STATUS_TEXT[task.status])} />
      <span className="truncate">{task.title}</span>
    </Link>
  );
}
