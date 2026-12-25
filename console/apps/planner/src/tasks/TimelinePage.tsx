import { useMemo } from "react";
import { GanttChart } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { EmptyState, SegmentedControl } from "@openkaldera/ui";
import type { Task } from "../api/schemas";
import { addDays } from "../model/dates";
import { criticalPath, taskSpan, timelineRange } from "../model/plans";
import { isOverdue } from "../model/tasks";
import { Gantt, GANTT_ZOOMS, GanttLegend, type GanttRow, type GanttTone, type GanttZoom } from "../shared/Gantt";
import { useTaskOrder } from "../shared/taskActions";
import { usePT, type PT } from "../shared/text";
import { useParam } from "../shared/useParam";
import { usePeople } from "../shared/usePlanner";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

const MAX_ROWS = 80;
/** Without a Done filter, work finished longer ago than this stays off the timeline. */
const DONE_DAYS = 14;

export function TimelinePage() {
  const t = usePT();
  const [zoom, setZoom] = useParam("zoom");
  const value = GANTT_ZOOMS.find((z) => z === zoom);
  return (
    <TaskViews view="timeline" extra={() => <SegmentedControl label={t("timelineZoom")} value={value ?? "day"} onChange={(z) => setZoom(z === "day" ? "" : z)} options={GANTT_ZOOMS.map((z) => ({ value: z, label: t(`zoom_${z}`) }))} />}>
      {(v) => <Timeline {...v} zoom={value ?? "day"} />}
    </TaskViews>
  );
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
      people: x.assignees,
      from: span.from,
      to: span.to,
      tone: taskTone(x, todayDay),
      progress: x.status === "done" ? 1 : cl,
      milestone: x.milestone,
      href: `${base}/tasks/${encodeURIComponent(x.id)}`,
      taskId: x.id,
      deps: x.depends_on,
      critical: critical.has(x.id),
      status: `${t(`status_${x.status}`)}, ${x.assignees.map(nameOf).join(", ") || t("unassigned")}`,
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

function Timeline({ tasks, todayDay, filter, zoom }: TaskViewState & { zoom: GanttZoom }) {
  const t = usePT();
  const people = usePeople();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const showOldDone = filter.status.includes("done");
  const cutoff = addDays(todayDay, -DONE_DAYS);
  const shown = useMemo(() => tasks.filter((x) => showOldDone || x.status !== "done" || (x.completed_at ?? "") >= cutoff), [tasks, showOldDone, cutoff]);
  const { rows, range } = useMemo(() => taskRows(shown.slice(0, MAX_ROWS * 2), todayDay, t, base, people.nameOf), [shown, todayDay, t, base, people.nameOf]);
  useTaskOrder(rows.slice(0, MAX_ROWS).map((r) => r.id));
  if (rows.length === 0) return <EmptyState headingLevel={2} icon={GanttChart} title={t("timelineEmptyTitle")} description={t("timelineEmptyBody")} />;
  return (
    <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1">
      <Gantt fill zoom={zoom} rows={rows.slice(0, MAX_ROWS)} range={range} todayDay={todayDay} label={t("timelineLabel", { count: Math.min(rows.length, MAX_ROWS) })} />
      <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-t border-line px-3 py-1.5 lg:px-4">
        <GanttLegend items={TASK_LEGEND(t)} />
        {rows.length > MAX_ROWS && <p className="text-xs text-fg-muted">{t("timelineTruncated", { shown: MAX_ROWS, total: rows.length })}</p>}
      </div>
    </div>
  );
}
