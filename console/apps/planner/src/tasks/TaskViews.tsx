import { useState, type ReactNode } from "react";
import { NavLink } from "react-router";
import { CalendarDays, GanttChart, KanbanSquare, List, Plus, Zap } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Button, ErrorState, Loading } from "@kalderaio/ui";
import { PlannerPage } from "../shared/Frame";
import { usePT } from "../shared/text";
import { usePermissionsFor } from "../shared/usePlanner";
import { FilterBar } from "./FilterBar";
import { QuickAddDialog } from "./QuickAdd";
import { TaskFormDialog } from "./TaskForm";
import { useTaskView, type TaskViewState } from "./useTaskView";

export type ViewId = "list" | "board" | "calendar" | "timeline";
const VIEWS = [
  { id: "list", path: "tasks", icon: List, label: "viewList" },
  { id: "board", path: "tasks/board", icon: KanbanSquare, label: "viewBoard" },
  { id: "calendar", path: "tasks/calendar", icon: CalendarDays, label: "viewCalendar" },
  { id: "timeline", path: "tasks/timeline", icon: GanttChart, label: "viewTimeline" },
] as const;

/** The frame of the four task views: one set of filters, kept in the URL, over list, board, calendar and timeline. */
export function TaskViews({ view, children, grouping = true, filters = true }: { view: ViewId; children: (v: TaskViewState) => ReactNode; grouping?: boolean; filters?: boolean }) {
  const t = usePT();
  const v = useTaskView();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [adding, setAdding] = useState<"quick" | "full" | null>(null);
  const current = VIEWS.find((x) => x.id === view)!;
  const path = `${base}/${current.path}`;
  // The list reads like a page; the board, calendar and timeline use the whole window.
  const workspace = view !== "list";
  const switcher = (
    <nav aria-label={t("taskViews")} className={`flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1 ${workspace ? "" : "shadow-card sm:inline-flex"}`}>
      {VIEWS.map((x) => (
        <NavLink
          key={x.id}
          to={{ pathname: `${base}/${x.path}`, search: v.search }}
          end
          className={({ isActive }) =>
            `inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium sm:flex-none ${isActive ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-surface-2 hover:text-fg"}`
          }
        >
          <x.icon aria-hidden className="size-4" />
          {t(x.label)}
        </NavLink>
      ))}
    </nav>
  );
  return (
    <PlannerPage
      title={t("tasksTitle")}
      description={t("tasksDescription")}
      workspace={workspace}
      toolbar={switcher}
      actions={
        <>
          <Button size={workspace ? "sm" : undefined} onClick={() => setAdding("quick")} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")} aria-keyshortcuts="n">
            <Zap aria-hidden className="size-4" />
            {t("quickAdd")}
          </Button>
          <Button size={workspace ? "sm" : undefined} variant="primary" className={workspace ? "max-sm:hidden" : undefined} onClick={() => setAdding("full")} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")}>
            <Plus aria-hidden className="size-4" />
            {t("newTask")}
          </Button>
        </>
      }
    >
      <section aria-label={t(current.label)} className={workspace ? "flex min-w-0 flex-1 flex-col bg-surface" : "min-w-0 rounded-xl border border-line bg-surface shadow-card"}>
        {filters && <FilterBar filter={v.filter} setFilter={v.setFilter} count={v.tasks.length} grouping={grouping} path={path} />}
        {v.query.isPending ? <Loading /> : v.query.isError ? <div className="p-5"><ErrorState error={v.query.error} onRetry={() => v.query.refetch()} /></div> : children(v)}
      </section>
      {adding === "quick" && <QuickAddDialog onClose={() => setAdding(null)} />}
      {adding === "full" && <TaskFormDialog onClose={() => setAdding(null)} />}
    </PlannerPage>
  );
}
