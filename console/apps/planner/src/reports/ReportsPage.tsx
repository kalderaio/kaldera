import { useMemo } from "react";
import { BarChart3, Download } from "lucide-react";
import { BarList, Button, Container, EmptyState, ErrorState, Loading, ProportionBar, StatTile } from "@kalderaio/ui";
import { usePlans, useSchedules, useTasks } from "../api/client";
import type { Task } from "../api/schemas";
import { addDays, daysBetween } from "../model/dates";
import { PLAN_STATUSES, TASK_KINDS } from "../model/domain";
import { complianceRate } from "../model/maintenance";
import { hoursByWeek, onTimeRate, overdueByTeam, weeklyTrend } from "../model/reports";
import { isOpen, isOverdue } from "../model/tasks";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT, type PT } from "../shared/text";
import { usePeople, useToday } from "../shared/usePlanner";
import { ComplianceHeat } from "../maintenance/ComplianceHeat";
import { TrendChart } from "./TrendChart";

const WEEKS = 12;

export function ReportsPage() {
  const t = usePT();
  const tasks = useTasks();
  const people = usePeople();
  const todayDay = useToday();
  return (
    <PlannerPage
      title={t("reportsTitle")}
      description={t("reportsDescription")}
      actions={
        tasks.data && (
          <Button onClick={() => downloadCsv(tasks.data, t, people.nameOf, todayDay)}>
            <Download aria-hidden className="size-4" />
            {t("exportCsv")}
          </Button>
        )
      }
    >
      {tasks.isPending ? <Loading /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : tasks.data.length === 0 ? <EmptyState icon={BarChart3} title={t("noReportTitle")} description={t("noReportBody")} /> : <Reports tasks={tasks.data} />}
    </PlannerPage>
  );
}

function Reports({ tasks }: { tasks: Task[] }) {
  const t = usePT();
  const todayDay = useToday();
  const people = usePeople();
  const plans = usePlans();
  const schedules = useSchedules();
  const trend = useMemo(() => weeklyTrend(tasks, todayDay, WEEKS), [tasks, todayDay]);
  const hours = useMemo(() => hoursByWeek(tasks, todayDay, WEEKS), [tasks, todayDay]);
  const open = tasks.filter(isOpen).length;
  const overdue = tasks.filter((x) => isOverdue(x, todayDay)).length;
  const done30 = tasks.filter((x) => x.completed_at && x.completed_at >= addDays(todayDay, -30)).length;
  const ot = onTimeRate(tasks, addDays(todayDay, -90));
  const cycle = median(tasks.filter((x) => x.completed_at && x.completed_at >= addDays(todayDay, -90)).map((x) => daysBetween(x.created_at.slice(0, 10), x.completed_at!)));
  const mLogs = (schedules.data ?? []).flatMap((s) => s.log).filter((l) => l.day >= addDays(todayDay, -365));
  const mRate = complianceRate(mLogs);
  const byTeam = overdueByTeam(tasks, people.list, todayDay);
  const byKind = TASK_KINDS.map((k) => ({ key: k, label: t(`kind_${k}`), count: tasks.filter((x) => isOpen(x) && x.kind === k).length })).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
  const planTones = { draft: "muted", proposed: "warn", approved: "info", in_progress: "info", done: "ok", cancelled: "muted" } as const;

  return (
    <div className="flex flex-col gap-5">
      <ul aria-label={t("reportKpis")} className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 md:grid-cols-3 xl:grid-cols-6">
        <li><StatTile label={t("kpiOpen")} value={fmt.num(open)} /></li>
        <li><StatTile label={t("tileOverdue")} value={fmt.num(overdue)} tone={overdue ? "bad" : "neutral"} hint={open ? t("ofOpen", { pct: fmt.pct(overdue / open) }) : undefined} /></li>
        <li><StatTile label={t("kpiDone30")} value={fmt.num(done30)} tone="ok" /></li>
        <li><StatTile label={t("kpiOnTime")} value={ot.done ? fmt.pct(ot.onTime / ot.done) : "—"} hint={t("kpiOnTimeHint", { count: ot.done })} tone={ot.done && ot.onTime / ot.done < 0.8 ? "warn" : "neutral"} /></li>
        <li><StatTile label={t("kpiCycle")} value={cycle === null ? "—" : t("daysValue", { count: cycle })} hint={t("kpiCycleHint")} /></li>
        <li><StatTile label={t("complianceYear")} value={mRate === null ? "—" : fmt.pct(mRate)} hint={t("visitsYear", { count: mLogs.length })} tone={mRate !== null && mRate < 0.8 ? "warn" : "neutral"} /></li>
      </ul>
      <Container title={t("trendTitle")} description={t("trendDescription", { weeks: WEEKS })}>
        <TrendChart weeks={trend} />
      </Container>
      <div className="grid gap-5 lg:grid-cols-2">
        <Container title={t("overdueByTeam")} description={t("overdueByTeamHint")}>
          {byTeam.length === 0 ? <EmptyState tone="ok" title={t("noOverdueTitle")} description={t("noOverdueBody")} /> : <BarList label={t("overdueByTeam")} items={byTeam.map((x) => ({ key: x.team || "-", label: x.team || t("unassigned"), count: x.count }))} />}
        </Container>
        <Container title={t("openByKind")}>
          {byKind.length === 0 ? <EmptyState tone="ok" title={t("noOpenTitle")} description={t("noOpenBody")} /> : <BarList label={t("openByKind")} items={byKind} />}
        </Container>
        <Container title={t("effortTitle")} description={t("effortDescription", { total: fmt.hours(hours.reduce((n, w) => n + w.hours, 0)) })}>
          <WeekBars weeks={hours} />
        </Container>
        <Container title={t("plansByStatus")}>
          <ProportionBar label={t("plansByStatus")} items={PLAN_STATUSES.map((s) => ({ key: s, label: t(`planStatus_${s}`), count: (plans.data ?? []).filter((p) => p.status === s).length, tone: planTones[s] }))} />
        </Container>
      </div>
      <Container title={t("complianceTitle")} description={t("complianceDescription")}>
        <ComplianceHeat schedules={schedules.data ?? []} />
      </Container>
    </div>
  );
}

function WeekBars({ weeks }: { weeks: { week: string; hours: number }[] }) {
  const t = usePT();
  const max = Math.max(1, ...weeks.map((w) => w.hours));
  return (
    <ol aria-label={t("effortTitle")} className="flex h-36 items-end gap-1.5">
      {weeks.map((w) => (
        <li key={w.week} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={t("effortWeek", { week: fmt.day(w.week), hours: fmt.hours(w.hours) })}>
          <span className="sr-only">{t("effortWeek", { week: fmt.day(w.week), hours: fmt.hours(w.hours) })}</span>
          <span aria-hidden className="w-full rounded-t-sm bg-accent/80" style={{ height: `${(w.hours / max) * 100}%`, minHeight: w.hours ? 2 : 0 }} />
          <span aria-hidden className="text-xs text-fg-muted">{fmt.day(w.week)}</span>
        </li>
      ))}
    </ol>
  );
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

function downloadCsv(tasks: Task[], t: PT, nameOf: (e: string) => string, todayDay: string) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const head = [t("fieldTitle"), t("fieldKind"), t("fieldStatus"), t("fieldPriority"), t("fieldAssignees"), t("fieldStart"), t("fieldDue"), t("fieldStations"), t("fieldEstimate"), t("loggedHours"), t("completedOn")];
  const rows = tasks.map((x) => [x.title, t(`kind_${x.kind}`), t(`status_${x.status}`), t(`priority_${x.priority}`), x.assignees.map(nameOf).join("; "), x.start ?? "", x.due ?? "", x.stations.join(" "), x.estimate_hours, x.logged_hours, x.completed_at ?? ""]);
  const csv = [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `planner-tasks-${todayDay}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
