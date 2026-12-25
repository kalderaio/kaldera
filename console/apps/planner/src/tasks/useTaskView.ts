import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { usePlans, useTasks } from "../api/client";
import { matchesFilter, parseFilter, sortTasks, withFilter, type TaskFilter } from "../model/tasks";
import { useMe, usePeople, useToday } from "../shared/usePlanner";

/** The tasks every view shows, filtered by the URL's filters, and a setter that keeps the URL in step. */
export function useTaskView() {
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => parseFilter(params), [params]);
  const q = useTasks();
  const plans = usePlans();
  const people = usePeople();
  const me = useMe();
  const todayDay = useToday();
  const planTitle = useMemo(() => new Map((plans.data ?? []).map((p) => [p.id, p.title])), [plans.data]);
  const tasks = useMemo(() => {
    const extra = (t: { assignees: string[]; plan_id: string }) => `${t.assignees.map(people.nameOf).join(" ")} ${planTitle.get(t.plan_id) ?? ""}`;
    return sortTasks((q.data ?? []).filter((t) => matchesFilter(t, filter, me, todayDay, extra)), filter.sort);
  }, [q.data, filter, me, todayDay, people, planTitle]);
  const setFilter = (next: Partial<TaskFilter>) => setParams((p) => withFilter(p, { ...parseFilter(p), ...next }), { replace: true });
  const byId = useMemo(() => new Map((q.data ?? []).map((t) => [t.id, t])), [q.data]);
  return { query: q, all: q.data ?? [], byId, tasks, filter, setFilter, search: params.toString(), planTitle, todayDay, me };
}
export type TaskViewState = ReturnType<typeof useTaskView>;
