import { clsx } from "clsx";
import { useMemo, useState, type DragEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckSquare, Diamond, Link2, MapPin, Plus } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Button, IconButton, Select } from "@openkaldera/ui";
import type { Task } from "../api/schemas";
import { addDays } from "../model/dates";
import { TASK_STATUSES, type TaskStatus } from "../model/domain";
import { checklistProgress, GROUP_ORDER, groupTasks, isOverdue, openBlockers, type GroupBy } from "../model/tasks";
import { Avatar, AvatarStack, KIND_ICON, PriorityMark, STATUS_ICON, STATUS_TEXT } from "../shared/bits";
import { TaskLink, useTaskActions, useTaskOrder } from "../shared/taskActions";
import { dueText, fmt, usePT } from "../shared/text";
import { useParam } from "../shared/useParam";
import { usePeople, usePermissionsFor, useStations } from "../shared/usePlanner";
import { groupLabel } from "./ListPage";
import { StatusMenu } from "./StatusControls";
import { TaskViews } from "./TaskViews";
import type { TaskViewState } from "./useTaskView";

const LANES = ["none", "assignee", "kind", "priority", "plan"] as const;
type Lane = (typeof LANES)[number];
/** Done cards older than this leave the board; the list keeps them. */
const DONE_DAYS = 14;
const COLUMN_PAGE = 50;

export function BoardPage() {
  const t = usePT();
  const [value, setLane] = useParam("lane");
  const lane = LANES.find((l) => l === value) ?? "none";
  return (
    <TaskViews view="board" extra={() => <Select width="auto" className="max-w-52" aria-label={t("swimlanes")} value={lane} onChange={(e) => setLane(e.target.value === "none" ? "" : e.target.value)} options={LANES.map((l) => ({ value: l, label: t(`lane_${l}`) }))} />}>
      {(v) => <Board {...v} lane={lane} />}
    </TaskViews>
  );
}

function Board({ tasks, byId, todayDay, planTitle, lane }: TaskViewState & { lane: Lane }) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  const cutoff = addDays(todayDay, -DONE_DAYS);
  const onBoard = useMemo(() => tasks.filter((x) => x.status !== "done" || (x.completed_at ?? "") >= cutoff), [tasks, cutoff]);
  const older = tasks.length - onBoard.length;
  const lanes = useMemo(() => groupTasks(onBoard, lane, todayDay, GROUP_ORDER[lane as GroupBy] as string[] | undefined).filter((g) => g.tasks.length > 0), [onBoard, lane, todayDay]);
  useTaskOrder(lanes.flatMap((g) => TASK_STATUSES.flatMap((s) => g.tasks.filter((x) => x.status === s).map((x) => x.id))));
  if (lane === "none" || lanes.length === 0) return <Columns tasks={onBoard} byId={byId} todayDay={todayDay} older={older} fill />;
  return (
    <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      {lanes.map((g) => {
        const name = groupLabel(t, lane, g.key, { planTitle, nameOf: people.nameOf, station: stations.label });
        return (
          <section key={g.key} aria-label={name}>
            <h2 className="sticky start-0 top-0 z-[2] flex items-center gap-2 border-b border-line bg-surface-2 px-4 py-1.5 text-xs font-semibold text-fg">
              {lane === "assignee" && g.key && <Avatar email={g.key} size="xs" decorative />}
              {name} <span className="font-normal tabular-nums text-fg-muted">{g.tasks.length}</span>
            </h2>
            <Columns tasks={g.tasks} byId={byId} todayDay={todayDay} />
          </section>
        );
      })}
    </div>
  );
}

function Columns({ tasks, byId, todayDay, older = 0, fill = false }: { tasks: Task[]; byId: Map<string, Task>; todayDay: string; older?: number; fill?: boolean }) {
  const [params] = useSearchParams();
  const done = new URLSearchParams(params);
  done.set("status", "done");
  const H = fill ? "h2" : "h3";
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const perms = usePermissionsFor();
  const { setStatus, add } = useTaskActions();
  const canMove = perms.can("planner.tasks.update");
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [limits, setLimits] = useState<Partial<Record<TaskStatus, number>>>({});
  const drop = (status: TaskStatus) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const task = byId.get(e.dataTransfer.getData("text/plain"));
    if (task) setStatus(task, status);
  };
  return (
    <div className={clsx("grid auto-cols-[minmax(14rem,1fr)] grid-flow-col gap-2 overflow-x-auto p-2 [scrollbar-width:thin] lg:px-4", fill && "lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)]")}>
      {TASK_STATUSES.map((s) => {
        const col = tasks.filter((x) => x.status === s);
        const limit = limits[s] ?? COLUMN_PAGE;
        const Icon = STATUS_ICON[s];
        const hours = col.reduce((n, x) => n + x.estimate_hours, 0);
        return (
          <section
            key={s}
            aria-label={t("columnLabel", { status: t(`status_${s}`), count: col.length })}
            onDragOver={canMove ? (e) => (e.preventDefault(), setOver(s)) : undefined}
            onDragLeave={() => setOver((o) => (o === s ? null : o))}
            onDrop={canMove ? drop(s) : undefined}
            className={clsx("flex min-w-0 flex-col rounded-lg border transition-colors", fill ? "min-h-40 lg:min-h-0" : "min-h-16", over === s ? "border-accent bg-accent-soft/40" : "border-transparent bg-surface-2/60")}
          >
            <header className="flex min-h-9 shrink-0 items-center gap-2 ps-3 pe-1.5">
              <Icon aria-hidden className={clsx("size-4", STATUS_TEXT[s])} />
              <H className="text-sm font-semibold text-fg">{t(`status_${s}`)}</H>
              <span className="text-xs tabular-nums text-fg-muted">{col.length}</span>
              {hours > 0 && <span title={t("columnHours")} className="ms-auto text-xs tabular-nums text-fg-muted">{t("hoursShort", { hours: fmt.hours(hours) })}</span>}
              {fill && s !== "done" && perms.can("planner.tasks.create") && <IconButton icon={Plus} label={t("addInColumn", { status: t(`status_${s}`) })} className={hours > 0 ? undefined : "ms-auto"} onClick={() => add({ status: s })} />}
            </header>
            <div className={clsx("px-1.5 pb-1.5", fill && "lg:min-h-0 lg:flex-1 lg:overflow-y-auto [scrollbar-width:thin]")}>
              <ul className="flex flex-col gap-1.5">
                {col.slice(0, limit).map((task) => (
                  <Card key={task.id} task={task} byId={byId} todayDay={todayDay} canMove={canMove} />
                ))}
              </ul>
              {col.length > limit && (
                <Button size="sm" variant="ghost" className="mt-1 w-full" onClick={() => setLimits((l) => ({ ...l, [s]: limit + COLUMN_PAGE }))}>
                  {t("showMore", { count: Math.min(COLUMN_PAGE, col.length - limit) })}
                </Button>
              )}
              {col.length === 0 && fill && <p className="px-1 py-4 text-center text-xs text-fg-muted">{t("columnEmpty")}</p>}
              {s === "done" && older > 0 && (
                <Link to={{ pathname: `${base}/tasks`, search: done.toString() }} className="block px-1 py-2 text-xs text-link hover:underline">
                  {t("boardDoneHidden", { count: older, days: DONE_DAYS })}
                </Link>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Card({ task, byId, todayDay, canMove }: { task: Task; byId: Map<string, Task>; todayDay: string; canMove: boolean }) {
  const t = usePT();
  const { peek } = useTaskActions();
  const cl = checklistProgress(task);
  const late = isOverdue(task, todayDay);
  const blockers = openBlockers(task, byId);
  const Kind = KIND_ICON[task.kind];
  return (
    <li
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", task.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      className={clsx("relative rounded-lg border bg-surface py-1.5 pe-2.5 ps-1.5 shadow-xs hover:border-accent/60", canMove && "cursor-grab active:cursor-grabbing", peek === task.id ? "border-accent ring-1 ring-accent" : task.status === "blocked" ? "border-bad/40" : "border-line")}
    >
      <div className="flex items-start gap-1">
        <span className="relative z-[1] inline-flex"><StatusMenu task={task} /></span>
        <TaskLink id={task.id} className="min-w-0 flex-1 break-words pt-0.5 text-sm font-medium text-fg after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-accent">
          {task.milestone && <Diamond aria-label={t("milestone")} className="me-1 inline size-3.5 -translate-y-px text-accent" />}
          {task.title}
        </TaskLink>
        <span className="pt-0.5"><PriorityMark priority={task.priority} /></span>
      </div>
      {task.status === "blocked" && task.blocked_reason && <p className="ms-7 line-clamp-2 text-xs text-bad">{task.blocked_reason}</p>}
      <div className="ms-7 mt-0.5 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
        <span title={t(`kind_${task.kind}`)}>
          <Kind aria-hidden className="size-3.5" />
          <span className="sr-only">{t(`kind_${task.kind}`)}</span>
        </span>
        {task.stations.length > 0 && (
          <span title={task.stations.join(", ")} className="inline-flex items-center gap-1">
            <MapPin aria-hidden className="size-3" />
            {task.stations.slice(0, 2).join(", ")}
            {task.stations.length > 2 && ` +${task.stations.length - 2}`}
          </span>
        )}
        {cl.total > 0 && (
          <span title={t("checklist")} className="inline-flex items-center gap-1 tabular-nums">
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
        <span className="ms-auto inline-flex items-center gap-2">
          {task.due && <span className={late ? "font-medium text-bad" : undefined}>{dueText(t, task.due, todayDay, task.status === "done")}</span>}
          {task.assignees.length > 0 && <AvatarStack emails={task.assignees} size="xs" max={2} />}
        </span>
      </div>
    </li>
  );
}
