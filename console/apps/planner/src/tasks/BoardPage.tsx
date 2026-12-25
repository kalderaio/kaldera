import { clsx } from "clsx";
import { useMemo, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { CheckSquare, Diamond, Link2, MapPin } from "lucide-react";
import { useCurrentApp, useNotify } from "@kalderaio/app-sdk";
import { Select } from "@kalderaio/ui";
import { usePatchTask } from "../api/client";
import type { Task } from "../api/schemas";
import { addDays } from "../model/dates";
import { TASK_STATUSES, type TaskStatus } from "../model/domain";
import { checklistProgress, GROUP_ORDER, groupTasks, isOverdue, openBlockers, type GroupBy } from "../model/tasks";
import { AvatarStack, KindTag, PriorityMark, STATUS_ICON, STATUS_TEXT } from "../shared/bits";
import { dueText, fmt, usePT } from "../shared/text";
import { usePeople, usePermissionsFor, useStations } from "../shared/usePlanner";
import { groupLabel } from "./ListPage";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

const LANES = ["none", "assignee", "kind", "priority", "plan"] as const;
/** Done cards older than this leave the board; the list keeps them. */
const DONE_DAYS = 14;

export function BoardPage() {
  return <TaskViews view="board" grouping={false}>{(v) => <Board {...v} />}</TaskViews>;
}

function Board({ tasks, byId, todayDay, planTitle }: TaskViewState) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  const [lane, setLane] = useState<GroupBy>("none");
  const cutoff = addDays(todayDay, -DONE_DAYS);
  const onBoard = useMemo(() => tasks.filter((x) => x.status !== "done" || (x.completed_at ?? "") >= cutoff), [tasks, cutoff]);
  const hidden = tasks.length - onBoard.length;
  const lanes = useMemo(() => groupTasks(onBoard, lane, todayDay, GROUP_ORDER[lane] as string[] | undefined).filter((g) => g.tasks.length > 0), [onBoard, lane, todayDay]);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 sm:px-5">
        <Select width="auto" aria-label={t("swimlanes")} value={lane} onChange={(e) => setLane(e.target.value as GroupBy)} options={LANES.map((l) => ({ value: l, label: t(`lane_${l}`) }))} />
        <span className="text-xs text-fg-muted">{t("boardHint")}</span>
        {hidden > 0 && <span className="ms-auto text-xs text-fg-muted">{t("boardDoneHidden", { count: hidden, days: DONE_DAYS })}</span>}
      </div>
      {lanes.length === 0 && <Columns tasks={[]} byId={byId} todayDay={todayDay} />}
      {lanes.map((g) => (
        <section key={g.key} aria-label={lane === "none" ? undefined : groupLabel(t, lane, g.key, { planTitle, nameOf: people.nameOf, station: stations.label })}>
          {lane !== "none" && (
            <h2 className="border-b border-line bg-surface-2 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted sm:px-5">
              {groupLabel(t, lane, g.key, { planTitle, nameOf: people.nameOf, station: stations.label })} <span className="font-normal tabular-nums">{g.tasks.length}</span>
            </h2>
          )}
          <Columns tasks={g.tasks} byId={byId} todayDay={todayDay} level={lane === "none" ? 2 : 3} />
        </section>
      ))}
    </div>
  );
}

function Columns({ tasks, byId, todayDay, level = 2 }: { tasks: Task[]; byId: Map<string, Task>; todayDay: string; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  const t = usePT();
  const notify = useNotify();
  const patch = usePatchTask();
  const perms = usePermissionsFor();
  const canMove = perms.can("planner.tasks.update");
  const [over, setOver] = useState<TaskStatus | null>(null);
  const move = (task: Task, status: TaskStatus) => {
    if (task.status === status) return;
    patch.mutate(
      { id: task.id, patch: { status } },
      {
        onSuccess: () => notify({ type: "success", header: t("movedTo", { title: task.title, status: t(`status_${status}`) }) }),
        onError: (e) => notify({ type: "error", header: t("moveFailed", { title: task.title }), content: e.message }),
      },
    );
  };
  const drop = (status: TaskStatus) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const task = byId.get(e.dataTransfer.getData("text/plain"));
    if (task) move(task, status);
  };
  return (
    <div className="grid grid-flow-col auto-cols-[minmax(15rem,1fr)] gap-3 overflow-x-auto p-3 sm:p-4 [scrollbar-width:thin]">
      {TASK_STATUSES.map((s) => {
        const col = tasks.filter((x) => x.status === s);
        const Icon = STATUS_ICON[s];
        const hours = col.reduce((n, x) => n + x.estimate_hours, 0);
        return (
          <section
            key={s}
            aria-label={t("columnLabel", { status: t(`status_${s}`), count: col.length })}
            onDragOver={canMove ? (e) => (e.preventDefault(), setOver(s)) : undefined}
            onDragLeave={() => setOver((o) => (o === s ? null : o))}
            onDrop={canMove ? drop(s) : undefined}
            className={clsx("flex min-h-40 flex-col gap-2 rounded-lg border bg-surface-2/50 p-2 transition-colors", over === s ? "border-accent bg-accent-soft/40" : "border-transparent")}
          >
            <header className="flex items-center gap-2 px-1 py-0.5">
              <Icon aria-hidden className={clsx("size-4", STATUS_TEXT[s])} />
              <H className="text-sm font-semibold text-fg">{t(`status_${s}`)}</H>
              <span className="text-xs tabular-nums text-fg-muted">{col.length}</span>
              {hours > 0 && <span className="ms-auto text-xs tabular-nums text-fg-subtle">{t("hoursShort", { hours: fmt.hours(hours) })}</span>}
            </header>
            <ul className="flex flex-col gap-2">
              {col.map((task) => (
                <Card key={task.id} task={task} byId={byId} todayDay={todayDay} canMove={canMove} onMove={(st) => move(task, st)} />
              ))}
            </ul>
            {col.length === 0 && <p className="px-1 py-4 text-center text-xs text-fg-subtle">{t("columnEmpty")}</p>}
          </section>
        );
      })}
    </div>
  );
}

function Card({ task, byId, todayDay, canMove, onMove }: { task: Task; byId: Map<string, Task>; todayDay: string; canMove: boolean; onMove: (s: TaskStatus) => void }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const cl = checklistProgress(task);
  const late = isOverdue(task, todayDay);
  const blockers = openBlockers(task, byId);
  return (
    <li
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", task.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      className={clsx("group rounded-lg border bg-surface p-3 shadow-card", canMove && "cursor-grab active:cursor-grabbing", task.status === "blocked" ? "border-bad/40" : "border-line")}
    >
      <div className="flex items-start gap-2">
        <Link to={`${base}/tasks/${encodeURIComponent(task.id)}`} className="min-w-0 flex-1 text-sm font-medium text-fg hover:underline">
          {task.milestone && <Diamond aria-label={t("milestone")} className="me-1 inline size-3.5 -translate-y-px text-accent" />}
          {task.title}
        </Link>
        <PriorityMark priority={task.priority} />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-fg-muted">
        <KindTag kind={task.kind} />
        {task.stations.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <MapPin aria-hidden className="size-3" />
            {task.stations.slice(0, 3).join(", ")}
            {task.stations.length > 3 && "…"}
          </span>
        )}
        {cl.total > 0 && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <CheckSquare aria-hidden className="size-3" />
            {t("checklistShort", { done: cl.done, total: cl.total })}
          </span>
        )}
        {blockers.length > 0 && (
          <span className="inline-flex items-center gap-1 text-warn">
            <Link2 aria-hidden className="size-3" />
            {t("waitingFor", { count: blockers.length })}
          </span>
        )}
      </div>
      {task.status === "blocked" && task.blocked_reason && <p className="mt-1.5 line-clamp-2 text-xs text-bad">{task.blocked_reason}</p>}
      <div className="mt-2.5 flex items-center gap-2">
        <AvatarStack emails={task.assignees} size="xs" />
        {task.due && <span className={clsx("ms-auto text-xs", late ? "font-medium text-bad" : "text-fg-muted")}>{dueText(t, task.due, todayDay, task.status === "done")}</span>}
      </div>
      {canMove && (
        <Select
          width="auto"
          aria-label={t("moveTask", { title: task.title })}
          value={task.status}
          onChange={(e) => onMove(e.target.value as TaskStatus)}
          options={TASK_STATUSES.map((s) => ({ value: s, label: t(`status_${s}`) }))}
          className="mt-2 h-7 w-full text-xs opacity-0 focus:opacity-100 group-hover:opacity-100 max-md:opacity-100"
        />
      )}
    </li>
  );
}
