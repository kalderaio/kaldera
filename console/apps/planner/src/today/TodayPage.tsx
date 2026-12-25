import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, CalendarClock, CircleCheck, CircleDot, CircleSlash, PartyPopper, Plus, Zap } from "lucide-react";
import { useCurrentApp, useNotify } from "@kalderaio/app-sdk";
import { Button, Container, EmptyState, ErrorState, Loading, SegmentedControl } from "@kalderaio/ui";
import { usePatchTask, usePlans, useSchedules, useTasks } from "../api/client";
import type { Task } from "../api/schemas";
import { weekDays } from "../model/dates";
import { isOverdue, sortTasks } from "../model/tasks";
import { workload } from "../model/workload";
import { STATUS_FILL } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { useMe, usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";
import { QuickAddDialog } from "../tasks/QuickAdd";
import { TaskRow } from "../tasks/TaskRow";
import { ActivePlans, MaintenanceDue, MyWeekLoad } from "./Panels";

export function TodayPage() {
  const t = usePT();
  const todayDay = useToday();
  const tasks = useTasks();
  const perms = usePermissionsFor();
  const [adding, setAdding] = useState(false);
  return (
    <PlannerPage
      title={t("todayTitle")}
      description={fmt.weekdayLong(todayDay)}
      actions={
        <Button variant="primary" onClick={() => setAdding(true)} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")} aria-keyshortcuts="n">
          <Zap aria-hidden className="size-4" />
          {t("quickAdd")}
        </Button>
      }
    >
      {tasks.isPending ? <Loading /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : <Today tasks={tasks.data} todayDay={todayDay} />}
      {adding && <QuickAddDialog onClose={() => setAdding(false)} defaults={{ due: todayDay }} />}
    </PlannerPage>
  );
}

function Today({ tasks, todayDay }: { tasks: Task[]; todayDay: string }) {
  const t = usePT();
  const me = useMe();
  const people = usePeople();
  const plans = usePlans();
  const schedules = useSchedules();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [scope, setScope] = useState<"me" | "all">("me");
  const scoped = useMemo(() => (scope === "me" ? tasks.filter((x) => x.assignees.includes(me)) : tasks), [tasks, scope, me]);
  const overdue = scoped.filter((x) => isOverdue(x, todayDay));
  const dueToday = scoped.filter((x) => x.status !== "done" && x.due === todayDay);
  const inProgress = scoped.filter((x) => x.status === "in_progress");
  const blocked = scoped.filter((x) => x.status === "blocked");
  const doneToday = scoped.filter((x) => x.completed_at === todayDay);
  const myDay = sortTasks(scoped.filter((x) => x.status !== "done" && ((x.due && x.due <= todayDay) || x.status === "in_progress" || x.status === "blocked")), "due");
  const load = useMemo(() => workload(people.list, tasks, todayDay, 1).get(me)?.[0], [people.list, tasks, todayDay, me]);
  const q = (s: string) => `${base}/tasks?${scope === "me" ? "assignee=me&" : ""}${s}`;

  const tiles = [
    { key: "overdue", label: t("tileOverdue"), count: overdue.length, icon: AlertTriangle, tone: "text-bad", ring: "border-bad/40 bg-bad-soft", href: q("due=overdue") },
    { key: "today", label: t("tileDueToday"), count: dueToday.length, icon: CalendarClock, tone: "text-warn", ring: "border-warn/40 bg-warn-soft", href: q("due=today&status=todo&status=in_progress&status=blocked") },
    { key: "progress", label: t("tileInProgress"), count: inProgress.length, icon: CircleDot, tone: "text-info", ring: "border-line bg-surface", href: q("status=in_progress") },
    { key: "blocked", label: t("tileBlocked"), count: blocked.length, icon: CircleSlash, tone: "text-bad", ring: "border-line bg-surface", href: q("status=blocked") },
    { key: "done", label: t("tileDoneToday"), count: doneToday.length, icon: CircleCheck, tone: "text-ok", ring: "border-line bg-surface", href: q("status=done") },
  ];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label={t("scope")}
          value={scope}
          onChange={setScope}
          options={[
            { value: "me", label: t("scope_me") },
            { value: "all", label: t("scope_all") },
          ]}
        />
      </div>
      <ul aria-label={t("tilesLabel")} className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 lg:grid-cols-5">
        {tiles.map((x) => (
          <li key={x.key}>
            <Link data-compact to={x.href} className={clsx("flex w-full flex-col rounded-xl border p-4 shadow-card transition-colors hover:border-accent", x.count > 0 && (x.key === "overdue" || x.key === "today") ? x.ring : "border-line bg-surface")}>
              <span className="flex items-center justify-between gap-2">
                <span className="type-eyebrow">{x.label}</span>
                <x.icon aria-hidden className={clsx("size-4", x.count > 0 ? x.tone : "text-fg-subtle")} />
              </span>
              <span className={clsx("type-figure mt-2 block text-[1.75rem] leading-9", x.count > 0 ? x.tone : "text-fg-muted")}>{fmt.num(x.count)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <WeekStrip tasks={scoped} todayDay={todayDay} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Container title={scope === "me" ? t("myDayTitle") : t("teamDayTitle")} description={t("myDayDescription")} flush>
          {myDay.length === 0 ? (
            <EmptyState icon={PartyPopper} tone="ok" title={t("clearTitle")} description={t("clearBody")} />
          ) : (
            <div className="divide-y divide-line">
              {myDay.slice(0, 12).map((x) => (
                <DayRow key={x.id} task={x} todayDay={todayDay} />
              ))}
            </div>
          )}
          {myDay.length > 12 && (
            <div className="border-t border-line px-5 py-2.5 text-sm">
              <Link to={q("status=todo&status=in_progress&status=blocked&sort=due")} className="text-link hover:underline">
                {t("seeAll", { count: myDay.length })}
              </Link>
            </div>
          )}
        </Container>
        <div className="flex min-w-0 flex-col gap-5">
          {scope === "me" && load && <MyWeekLoad load={load} />}
          <MaintenanceDue schedules={schedules.data ?? []} />
          <ActivePlans plans={plans.data ?? []} todayDay={todayDay} />
        </div>
      </div>
    </div>
  );
}

/** A row with a one-click done, the most common action of the day. */
function DayRow({ task, todayDay }: { task: Task; todayDay: string }) {
  const t = usePT();
  const patch = usePatchTask();
  const notify = useNotify();
  const perms = usePermissionsFor();
  return (
    <div className="flex items-center gap-1 pe-3">
      <div className="min-w-0 flex-1">
        <ul>
          <TaskRow task={task} todayDay={todayDay} />
        </ul>
      </div>
      {perms.can("planner.tasks.update") && (
        <Button
          size="sm"
          variant="ghost"
          loading={patch.isPending}
          onClick={() =>
            patch.mutate(
              { id: task.id, patch: { status: "done" } },
              {
                onSuccess: () => notify({ type: "success", header: t("markedDone", { title: task.title }) }),
                onError: (e) => notify({ type: "error", header: t("moveFailed", { title: task.title }), content: e.message }),
              },
            )
          }
          aria-label={t("markDoneTask", { title: task.title })}
        >
          <CircleCheck aria-hidden className="size-4" />
          <span className="hidden sm:inline">{t("done")}</span>
        </Button>
      )}
    </div>
  );
}

/** The week at a glance: each day's tasks by status, today marked. */
function WeekStrip({ tasks, todayDay }: { tasks: Task[]; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const perms = usePermissionsFor();
  const [creating, setCreating] = useState<string | null>(null);
  const days = weekDays(todayDay);
  const per = days.map((d) => tasks.filter((x) => x.due === d));
  const max = Math.max(4, ...per.map((p) => p.length));
  return (
    <Container title={t("weekTitle")} description={t("weekDescription")}>
      <ol className="grid grid-cols-7 gap-1.5 sm:gap-3">
        {days.map((d, i) => {
          const list = per[i]!;
          const by = (["done", "in_progress", "blocked", "todo"] as const).map((s) => ({ s, n: list.filter((x) => x.status === s).length }));
          const isToday = d === todayDay;
          const past = d < todayDay;
          const late = list.filter((x) => isOverdue(x, todayDay)).length;
          return (
            <li key={d} className={clsx("flex min-w-0 flex-col gap-2 rounded-lg p-1.5 sm:p-2", isToday ? "bg-accent-soft/60 ring-1 ring-accent/40" : "")}>
              <span className="flex items-baseline justify-between gap-1">
                <span className={clsx("text-xs font-medium", isToday ? "text-accent" : past ? "text-fg-subtle" : "text-fg-muted")}>{fmt.weekday(d)}</span>
                <span className={clsx("text-xs tabular-nums", isToday ? "font-semibold text-accent" : "text-fg-subtle")}>{Number(d.slice(8))}</span>
              </span>
              <Link
                to={`${base}/tasks/calendar`}
                aria-label={t("weekDayLabel", { date: fmt.weekdayLong(d), count: list.length, late })}
                className="flex h-20 flex-col-reverse overflow-hidden rounded-md bg-surface-2 hover:ring-1 hover:ring-accent"
              >
                {by.map(({ s, n }) => n > 0 && <span key={s} aria-hidden style={{ height: `${(n / max) * 100}%`, background: STATUS_FILL[s] }} className="w-full border-t border-surface first:border-t-0" />)}
              </Link>
              <span className={clsx("text-center text-xs tabular-nums", late ? "font-semibold text-bad" : "text-fg-muted")}>{list.length}</span>
              {perms.can("planner.tasks.create") && !past && (
                <button type="button" onClick={() => setCreating(d)} aria-label={t("addOnDay", { date: fmt.weekdayLong(d) })} className="mx-auto hidden rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg sm:block">
                  <Plus aria-hidden className="size-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <ul aria-hidden className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {(["todo", "in_progress", "blocked", "done"] as const).map((s) => (
          <li key={s} className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: STATUS_FILL[s] }} />
            {t(`status_${s}`)}
          </li>
        ))}
      </ul>
      {creating && <QuickAddDialog defaults={{ due: creating }} onClose={() => setCreating(null)} />}
    </Container>
  );
}
