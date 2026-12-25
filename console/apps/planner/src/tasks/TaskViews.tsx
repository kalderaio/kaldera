import type { ReactNode } from "react";
import { CalendarDays, GanttChart, KanbanSquare, List } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { ErrorState, Loading } from "@openkaldera/ui";
import { NewTaskButton, PlannerPage } from "../shared/Frame";
import { ViewTabs } from "../shared/ViewTabs";
import { usePT } from "../shared/text";
import { FilterBar } from "./FilterBar";
import { useTaskView, type TaskViewState } from "./useTaskView";

export type ViewId = "list" | "board" | "calendar" | "timeline";
const VIEWS = [
  { id: "list", path: "tasks", icon: List, label: "viewList" },
  { id: "board", path: "tasks/board", icon: KanbanSquare, label: "viewBoard" },
  { id: "calendar", path: "tasks/calendar", icon: CalendarDays, label: "viewCalendar" },
  { id: "timeline", path: "tasks/timeline", icon: GanttChart, label: "viewTimeline" },
] as const;

/** The frame of the four task views: one set of filters, kept in the URL, over list, board, calendar and timeline. */
export function TaskViews({ view, children, grouping = false, extra }: { view: ViewId; children: (v: TaskViewState) => ReactNode; grouping?: boolean; extra?: (v: TaskViewState) => ReactNode }) {
  const t = usePT();
  const v = useTaskView();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const current = VIEWS.find((x) => x.id === view)!;
  return (
    <PlannerPage
      fill
      title={t("tasksTitle")}
      description={t("tasksDescription")}
      toolbar={<ViewTabs label={t("taskViews")} tabs={VIEWS.map((x) => ({ to: { pathname: `${base}/${x.path}`, search: v.search }, icon: x.icon, label: t(x.label) }))} />}
      actions={<NewTaskButton />}
    >
      <section aria-label={t(current.label)} className="flex min-w-0 flex-1 flex-col bg-surface max-lg:rounded-xl max-lg:border max-lg:border-line lg:min-h-0">
        <FilterBar filter={v.filter} setFilter={v.setFilter} count={v.tasks.length} grouping={grouping} path={`${base}/${current.path}`} extra={extra?.(v)} />
        {v.query.isPending ? <Loading /> : v.query.isError ? <div className="p-5"><ErrorState error={v.query.error} onRetry={() => v.query.refetch()} /></div> : children(v)}
      </section>
    </PlannerPage>
  );
}
