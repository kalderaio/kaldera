import { useMemo } from "react";
import { GanttChart } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { EmptyState } from "@kalderaio/ui";
import type { Task } from "../api/schemas";
import { addDays } from "../model/dates";
import { criticalPath, taskSpan, timelineRange } from "../model/plans";
import { isOverdue } from "../model/tasks";
import { Gantt, GanttLegend, type GanttRow, type GanttTone } from "../shared/Gantt";
import { usePT, type PT } from "../shared/text";
import { usePeople } from "../shared/usePlanner";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

const MAX_ROWS = 80;
/** Without a Done filter, work finished longer ago than this stays off the timeline. */
const DONE_DAYS = 14;

export function TimelinePage() {
  return <TaskViews view="timeline" grouping={false}>{(v) => <Timeline {...v} />}</TaskViews>;
}

export function taskTone(task: Task, todayDay: string): GanttTone {
  if (task.status === "done") return "ok";
  if (task.status === "blocked") return "bad";
  if (isOverdue(task, todayDay)) return "warn";
  return task.status === "in_progress" ? "accent" : "muted";
}

export function taskRows(tasks: Task[], todayDay: string, t: PT, base: string, nameOf: (e: string) => string): { rows: GanttRow[]; range: { from: string; to: string } } {
  const dated = tasks.filter((x) => taskSpan(x)).sort((a, b) => taskSpan(a)!.from.localeCompare(taskSpan(b)!.from) || (a.due ?? "").localeCompare(b.due ?? ""));
  const critical = criticalPath(dated);
  const rows = dated.map((x): GanttRow => {
    const span = taskSpan(x)!;
    const cl = x.checklist.length ? x.checklist.filter((c) => c.done).length / x.checklist.length : undefined;
    return {
      id: x.id,
      label: x.title,
      sublabel: x.assignees.map(nameOf).join(", ") || t("unassigned"),
      from: span.from,
      to: span.to,
      tone: taskTone(x, todayDay),
      progress: x.status === "done" ? 1 : cl,
      milestone: x.milestone,
      href: `${base}/tasks/${encodeURIComponent(x.id)}`,
      deps: x.depends_on,
      critical: critical.has(x.id),
      status: t(`status_${x.status}`),
    };
  });
  return { rows, range: timelineRange(rows, todayDay) };
}

export const TASK_LEGEND = (t: PT) => [
  { tone: "muted" as const, text: t("status_todo") },
  { tone: "accent" as const, text: t("status_in_progress") },
  { tone: "bad" as const, text: t("status_blocked") },
  { tone: "warn" as const, text: t("legendOverdue") },
  { tone: "ok" as const, text: t("status_done") },
  { tone: "milestone" as const, text: t("milestone") },
  { tone: "critical" as const, text: t("criticalPath") },
  { tone: "today" as const, text: t("todayShort") },
];

function Timeline({ tasks, todayDay, filter }: TaskViewState) {
  const t = usePT();
  const people = usePeople();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const showOldDone = filter.status.includes("done");
  const cutoff = addDays(todayDay, -DONE_DAYS);
  const shown = useMemo(() => tasks.filter((x) => showOldDone || x.status !== "done" || (x.completed_at ?? "") >= cutoff), [tasks, showOldDone, cutoff]);
  const { rows, range } = useMemo(() => taskRows(shown.slice(0, MAX_ROWS * 2), todayDay, t, base, people.nameOf), [shown, todayDay, t, base, people.nameOf]);
  if (rows.length === 0) return <EmptyState headingLevel={2} icon={GanttChart} title={t("timelineEmptyTitle")} description={t("timelineEmptyBody")} />;
  return (
    <div className="flex flex-col gap-3 p-3 sm:p-4">
      <GanttLegend items={TASK_LEGEND(t)} />
      <div className="overflow-hidden rounded-lg border border-line">
        <Gantt rows={rows.slice(0, MAX_ROWS)} range={range} todayDay={todayDay} label={t("timelineLabel", { count: Math.min(rows.length, MAX_ROWS) })} />
      </div>
      {rows.length > MAX_ROWS && <p className="text-xs text-fg-muted">{t("timelineTruncated", { shown: MAX_ROWS, total: rows.length })}</p>}
    </div>
  );
}
