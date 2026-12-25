import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ListChecks, Plus } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Button, Container, EmptyState, ErrorState, Loading } from "@kalderaio/ui";
import { useTasks } from "../api/client";
import type { Plan } from "../api/schemas";
import { isPlanEditable } from "../model/domain";
import { sortTasks } from "../model/tasks";
import { Gantt, GanttLegend } from "../shared/Gantt";
import { usePT } from "../shared/text";
import { usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";
import { QuickAddDialog } from "../tasks/QuickAdd";
import { TaskRow } from "../tasks/TaskRow";
import { TASK_LEGEND, taskRows } from "../tasks/TimelinePage";

export function PlanTasks({ plan }: { plan: Plan }) {
  const t = usePT();
  const q = useTasks();
  const todayDay = useToday();
  const people = usePeople();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [adding, setAdding] = useState(false);
  const tasks = useMemo(() => (q.data ?? []).filter((x) => x.plan_id === plan.id && !x.parent_id), [q.data, plan.id]);
  const gantt = useMemo(() => taskRows(tasks, todayDay, t, base, people.nameOf), [tasks, todayDay, t, base, people.nameOf]);
  const range = { from: gantt.range.from < plan.start ? gantt.range.from : plan.start, to: gantt.range.to > plan.end ? gantt.range.to : plan.end };
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const canAdd = perms.can("planner.tasks.create") && isPlanEditable(plan.status);
  return (
    <div className="flex flex-col gap-5">
      {gantt.rows.length > 0 && (
        <Container title={t("planTimeline")} description={t("planTimelineHint")} flush>
          <div className="px-5 pt-3">
            <GanttLegend items={TASK_LEGEND(t)} />
          </div>
          <div className="mt-3 border-t border-line">
            <Gantt rows={gantt.rows} range={range} todayDay={todayDay} label={t("planTimeline")} />
          </div>
        </Container>
      )}
      <Container
        title={t("planTasks")}
        description={t("tasksDoneShort", { done: tasks.filter((x) => x.status === "done").length, total: tasks.length })}
        actions={
          <>
            <Link to={`${base}/tasks/board?plan=${encodeURIComponent(plan.id)}`} className="text-sm text-link hover:underline">{t("openOnBoard")}</Link>
            {canAdd && (
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus aria-hidden className="size-4" />
                {t("addTask")}
              </Button>
            )}
          </>
        }
        flush
      >
        {tasks.length === 0 ? (
          <EmptyState icon={ListChecks} title={t("planNoTasksTitle")} description={t("planNoTasksBody")} />
        ) : (
          <ul className="divide-y divide-line">
            {sortTasks(tasks, "due").map((x) => (
              <TaskRow key={x.id} task={x} todayDay={todayDay} />
            ))}
          </ul>
        )}
      </Container>
      {adding && <QuickAddDialog defaults={{ plan_id: plan.id }} onClose={() => setAdding(false)} />}
    </div>
  );
}
