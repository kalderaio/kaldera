import { useMemo, useState } from "react";
import { ListChecks, SearchX } from "lucide-react";
import { useNotify } from "@kalderaio/app-sdk";
import { Button, EmptyState, ErrorState, Input, Select } from "@kalderaio/ui";
import { useBulkTasks, type BulkPatch } from "../api/client";
import type { Task } from "../api/schemas";
import { PRIORITIES, TASK_STATUSES } from "../model/domain";
import { activeFilters, GROUP_ORDER, groupTasks, type GroupBy } from "../model/tasks";
import { usePT, type PT } from "../shared/text";
import { usePeople, usePermissionsFor, useStations } from "../shared/usePlanner";
import { TaskRow } from "./TaskRow";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

const PAGE = 100;

export function ListPage() {
  return <TaskViews view="list">{(v) => <TaskList {...v} />}</TaskViews>;
}

function TaskList({ tasks, byId, filter, planTitle, todayDay, setFilter }: TaskViewState) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  const perms = usePermissionsFor();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const canBulk = perms.can("planner.tasks.update");
  const shown = tasks.slice(0, limit);
  const groups = useMemo(() => groupTasks(shown, filter.group, todayDay, GROUP_ORDER[filter.group] as string[] | undefined).filter((g) => g.tasks.length > 0), [shown, filter.group, todayDay]);
  const visibleIds = tasks.map((x) => x.id);
  const sel = [...selected].filter((id) => byId.has(id));
  const toggle = (id: string, on: boolean) => setSelected((s) => {
    const n = new Set(s);
    if (on) n.add(id);
    else n.delete(id);
    return n;
  });

  if (tasks.length === 0)
    return activeFilters(filter) > 0 ? (
      <EmptyState headingLevel={2} icon={SearchX} title={t("noMatchTitle")} description={t("noMatchBody")} action={<Button onClick={() => setFilter({ q: "", status: [], kind: [], priority: [], assignee: [], station: [], plan: "", due: "" })}>{t("clearFilters")}</Button>} />
    ) : (
      <EmptyState headingLevel={2} icon={ListChecks} title={t("noTasksTitle")} description={t("noTasksBody")} />
    );

  return (
    <>
      {canBulk && (
        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface-2/40 px-4 py-2 sm:px-5">
          <label className="inline-flex items-center gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={sel.length > 0 && visibleIds.every((id) => selected.has(id))}
              ref={(el) => {
                if (el) el.indeterminate = sel.length > 0 && !visibleIds.every((id) => selected.has(id));
              }}
              onChange={(e) => setSelected(e.target.checked ? new Set(visibleIds) : new Set())}
            />
            {sel.length ? t("selectedCount", { count: sel.length }) : t("selectAll")}
          </label>
          {sel.length > 0 && <BulkBar ids={sel} onDone={() => setSelected(new Set())} />}
        </div>
      )}
      {groups.map((g) => (
        <section key={g.key} aria-label={filter.group === "none" ? t("tasksTitle") : groupLabel(t, filter.group, g.key, { planTitle, nameOf: people.nameOf, station: stations.label })}>
          {filter.group !== "none" && (
            <h2 className="sticky top-0 z-[1] flex items-center gap-2 border-b border-line bg-surface-2 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted sm:px-5">
              {groupLabel(t, filter.group, g.key, { planTitle, nameOf: people.nameOf, station: stations.label })}
              <span className="font-normal tabular-nums">{g.tasks.length}</span>
            </h2>
          )}
          <ul className="divide-y divide-line">
            {g.tasks.map((task) => (
              <TaskRow
                key={`${g.key}-${task.id}`}
                task={task}
                todayDay={todayDay}
                parentTitle={task.parent_id ? byId.get(task.parent_id)?.title : undefined}
                planTitle={filter.group === "plan" ? undefined : planTitle.get(task.plan_id)}
                selected={selected.has(task.id)}
                onSelect={canBulk ? (on) => toggle(task.id, on) : undefined}
              />
            ))}
          </ul>
        </section>
      ))}
      {tasks.length > limit && (
        <div className="flex justify-center border-t border-line p-3">
          <Button variant="ghost" onClick={() => setLimit((n) => n + PAGE)}>
            {t("showMore", { count: Math.min(PAGE, tasks.length - limit) })}
          </Button>
        </div>
      )}
    </>
  );
}

export function groupLabel(t: PT, by: GroupBy, key: string, ctx: { planTitle: Map<string, string>; nameOf: (e: string) => string; station: (c: string) => string }): string {
  switch (by) {
    case "status":
      return t(`status_${key as Task["status"]}`);
    case "kind":
      return t(`kind_${key as Task["kind"]}`);
    case "priority":
      return t(`priority_${key as Task["priority"]}`);
    case "plan":
      return key ? (ctx.planTitle.get(key) ?? key) : t("noPlan");
    case "assignee":
      return key ? ctx.nameOf(key) : t("unassigned");
    case "station":
      return key ? ctx.station(key) : t("noStation");
    case "due":
      return t(`bucket_${key as "overdue"}`);
    default:
      return "";
  }
}

function BulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const t = usePT();
  const people = usePeople();
  const notify = useNotify();
  const bulk = useBulkTasks();
  const run = (patch: BulkPatch) =>
    bulk.mutate(
      { ids, patch },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("bulkDone", { count: ids.length }) });
          onDone();
        },
      },
    );
  return (
    <div role="group" aria-label={t("bulkLabel")} className="flex flex-wrap items-center gap-2">
      <Select width="auto" aria-label={t("bulkStatus")} value="" placeholder={t("bulkStatus")} options={TASK_STATUSES.map((s) => ({ value: s, label: t(`status_${s}`) }))} onChange={(e) => run({ status: e.target.value as Task["status"] })} />
      <Select width="auto" aria-label={t("bulkPriority")} value="" placeholder={t("bulkPriority")} options={PRIORITIES.map((s) => ({ value: s, label: t(`priority_${s}`) }))} onChange={(e) => run({ priority: e.target.value as Task["priority"] })} />
      <Select width="auto" aria-label={t("bulkAssign")} value="" placeholder={t("bulkAssign")} options={people.list.map((p) => ({ value: p.email, label: p.display_name }))} onChange={(e) => run({ assignees: [e.target.value] })} />
      <Input type="date" aria-label={t("bulkDue")} className="w-auto" onChange={(e) => e.target.value && run({ due: e.target.value })} />
      <Button size="sm" variant="ghost" onClick={onDone}>
        {t("clearSelection")}
      </Button>
      {bulk.isError && (
        <div className="basis-full">
          <ErrorState error={bulk.error} />
        </div>
      )}
    </div>
  );
}
