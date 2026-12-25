import { useMemo } from "react";
import { Link } from "react-router";
import { CircleCheck, PartyPopper } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Container, EmptyState, ErrorState, IconButton, Loading, SegmentedControl } from "@openkaldera/ui";
import { usePlans, useSchedules, useTasks } from "../api/client";
import type { Task } from "../api/schemas";
import { addDays } from "../model/dates";
import { isOverdue, sortTasks } from "../model/tasks";
import { workload } from "../model/workload";
import { NewTaskButton, PlannerPage } from "../shared/Frame";
import { StatStrip, type Stat } from "../shared/StatStrip";
import { useTaskActions, useTaskOrder } from "../shared/taskActions";
import { fmt, usePT } from "../shared/text";
import { useParam } from "../shared/useParam";
import { useMe, usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";
import { TaskRow } from "../tasks/TaskRow";
import { ActivePlans, MaintenanceDue, Waiting, WeekPanel } from "./Panels";

type Scope = "me" | "all";
const GROUP_ROWS = 10;

export function TodayPage() {
  const t = usePT();
  const todayDay = useToday();
  const tasks = useTasks();
  const [param, setParam] = useParam("scope");
  const scope: Scope = param === "all" ? "all" : "me";
  return (
    <PlannerPage
      title={t("todayTitle")}
      toolbar={
        <>
          <span className="text-sm text-fg-muted">{fmt.weekdayLong(todayDay)}</span>
          <SegmentedControl
            label={t("scope")}
            value={scope}
            onChange={(s) => setParam(s === "all" ? "all" : "")}
            options={[
              { value: "me", label: t("scope_me") },
              { value: "all", label: t("scope_all") },
            ]}
          />
        </>
      }
      actions={<NewTaskButton />}
    >
      {tasks.isPending ? <Loading /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : <Today tasks={tasks.data} todayDay={todayDay} scope={scope} />}
    </PlannerPage>
  );
}

function Today({ tasks, todayDay, scope }: { tasks: Task[]; todayDay: string; scope: Scope }) {
  const t = usePT();
  const me = useMe();
  const people = usePeople();
  const plans = usePlans();
  const schedules = useSchedules();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const scoped = useMemo(() => (scope === "me" ? tasks.filter((x) => x.assignees.includes(me)) : tasks), [tasks, scope, me]);
  const load = useMemo(() => workload(people.list, tasks, todayDay, 1).get(me)?.[0], [people.list, tasks, todayDay, me]);
  const groups = useMemo(() => {
    const open = sortTasks(scoped.filter((x) => x.status !== "done"), "due");
    const seen = new Set<string>();
    // Each task once, in the first group it fits: what is late first, what is coming last.
    const take = (key: "overdue" | "today" | "progress" | "blocked" | "next", fits: (x: Task) => boolean, query: string) => {
      const list = open.filter((x) => !seen.has(x.id) && fits(x));
      for (const x of list) seen.add(x.id);
      return { key, list, query };
    };
    return [
      take("overdue", (x) => isOverdue(x, todayDay), "due=overdue"),
      take("today", (x) => x.due === todayDay, "due=today"),
      take("progress", (x) => x.status === "in_progress", "status=in_progress"),
      take("blocked", (x) => x.status === "blocked", "status=blocked"),
      take("next", (x) => !!x.due && x.due <= addDays(todayDay, 7), "due=next7"),
    ].filter((g) => g.list.length > 0);
  }, [scoped, todayDay]);
  useTaskOrder(groups.flatMap((g) => g.list.slice(0, GROUP_ROWS).map((x) => x.id)));
  const q = (s: string) => `${base}/tasks?${scope === "me" ? "assignee=me&" : ""}${s}`;
  const count = (fits: (x: Task) => boolean) => scoped.filter(fits).length;
  const tile = (label: string, n: number, tone: Stat["tone"], query: string): Stat => ({ label, value: fmt.num(n), tone: n > 0 ? tone : "neutral", to: q(query) });

  return (
    <div className="flex flex-col gap-3">
      <StatStrip
        label={t("tilesLabel")}
        stats={[
          tile(t("tileOverdue"), count((x) => isOverdue(x, todayDay)), "bad", "due=overdue"),
          tile(t("tileDueToday"), count((x) => x.status !== "done" && x.due === todayDay), "warn", "due=today&status=todo&status=in_progress&status=blocked"),
          tile(t("tileInProgress"), count((x) => x.status === "in_progress"), "info", "status=in_progress"),
          tile(t("tileBlocked"), count((x) => x.status === "blocked"), "bad", "status=blocked"),
          tile(t("tileDoneToday"), count((x) => x.completed_at === todayDay), "ok", "status=done&sort=updated"),
        ]}
      />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <Container title={scope === "me" ? t("myDayTitle") : t("teamDayTitle")} flush className="overflow-hidden">
          {groups.length === 0 ? (
            <EmptyState icon={PartyPopper} tone="ok" title={t("clearTitle")} description={t("clearBody")} />
          ) : (
            groups.map((g) => (
              <section key={g.key} aria-labelledby={`day-${g.key}`}>
                <h3 id={`day-${g.key}`} className="flex h-8 items-center gap-2 border-b border-line bg-surface-2/60 px-4 text-xs font-semibold text-fg">
                  {t(`dayGroup_${g.key}`)}
                  <span className="font-normal tabular-nums text-fg-muted">{g.list.length}</span>
                  {g.list.length > GROUP_ROWS && (
                    <Link to={q(g.query)} className="ms-auto font-normal text-link hover:underline">{t("seeAll", { count: g.list.length })}</Link>
                  )}
                </h3>
                <ul className="divide-y divide-line border-b border-line">
                  {g.list.slice(0, GROUP_ROWS).map((x) => (
                    <TaskRow key={x.id} task={x} todayDay={todayDay} action={<DoneButton task={x} />} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </Container>
        <div className="flex min-w-0 flex-col gap-3">
          <Waiting plans={plans.data ?? []} />
          <WeekPanel tasks={scoped} load={scope === "me" ? load : undefined} todayDay={todayDay} />
          <MaintenanceDue schedules={schedules.data ?? []} />
          <ActivePlans plans={plans.data ?? []} todayDay={todayDay} />
        </div>
      </div>
    </div>
  );
}

function DoneButton({ task }: { task: Task }) {
  const t = usePT();
  const { setStatus } = useTaskActions();
  if (!usePermissionsFor().can("planner.tasks.update")) return null;
  return <IconButton icon={CircleCheck} label={t("markDoneTask", { title: task.title })} onClick={() => setStatus(task, "done")} />;
}
