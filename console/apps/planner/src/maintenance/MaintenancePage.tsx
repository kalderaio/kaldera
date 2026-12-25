import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CalendarPlus, CheckCircle2, Plus, Wrench } from "lucide-react";
import { useAppNavigate, useCurrentApp, useNotify } from "@kalderaio/app-sdk";
import { Button, Container, EmptyState, ErrorState, linkButtonClass, Loading, Select, StatTile } from "@kalderaio/ui";
import { useScheduleTask, useSchedules } from "../api/client";
import type { Schedule } from "../api/schemas";
import { MAINTENANCE_STATES, type MaintenanceState } from "../model/domain";
import { complianceRate, STATE_RANK, worstState } from "../model/maintenance";
import { addDays } from "../model/dates";
import { PersonLabel } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { placeKey, useInfrastructure } from "../shared/infrastructure";
import { dueText, fmt, usePT } from "../shared/text";
import { usePermissionsFor, useToday } from "../shared/usePlanner";
import { ComplianceHeat } from "./ComplianceHeat";
import { MarkDoneDialog, ScheduleDialog } from "./MaintenanceDialogs";
import { MaintenanceStateBadge, STATE_FILL } from "./StateBadge";

export function MaintenancePage() {
  const t = usePT();
  const q = useSchedules();
  const perms = usePermissionsFor();
  const [creating, setCreating] = useState(false);
  return (
    <PlannerPage
      title={t("maintenanceTitle")}
      description={t("maintenanceDescription")}
      actions={
        <Button variant="primary" onClick={() => setCreating(true)} disabled={!perms.can("planner.maintenance.update")} disabledReason={perms.reason("planner.maintenance.update")}>
          <Plus aria-hidden className="size-4" />
          {t("newSchedule")}
        </Button>
      }
    >
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.length === 0 ? <EmptyState headingLevel={2} icon={Wrench} title={t("noSchedulesTitle")} description={t("noSchedulesBody")} /> : <Overview schedules={q.data} />}
      {creating && <ScheduleDialog onClose={() => setCreating(false)} />}
    </PlannerPage>
  );
}

function Overview({ schedules }: { schedules: Schedule[] }) {
  const t = usePT();
  const todayDay = useToday();
  const infra = useInfrastructure();
  const [params, setParams] = useSearchParams();
  const station = params.get("station") ?? "";
  const state = (MAINTENANCE_STATES as readonly string[]).includes(params.get("state") ?? "") ? (params.get("state") as MaintenanceState) : "";
  const count = (s: MaintenanceState) => schedules.filter((x) => x.state === s).length;
  const yearLogs = schedules.flatMap((s) => s.log).filter((l) => l.day >= addDays(todayDay, -365));
  const rate = complianceRate(yearLogs);
  const byStation = useMemo(() => {
    const m = new Map<string, Schedule[]>();
    for (const s of schedules) m.set(placeKey(s), [...(m.get(placeKey(s)) ?? []), s]);
    // Stations first by code, then the other places by name.
    const isStation = (k: string) => infra.place(k).short === k;
    return [...m].sort(([a], [b]) => Number(isStation(b)) - Number(isStation(a)) || infra.place(a).label.localeCompare(infra.place(b).label));
  }, [schedules, infra]);
  const shown = schedules.filter((s) => (!station || placeKey(s) === station) && (!state || s.state === state)).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (a.next_due ?? "").localeCompare(b.next_due ?? ""));
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  return (
    <div className="flex flex-col gap-5">
      <ul aria-label={t("maintenanceSummary")} className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 md:grid-cols-5">
        <li><StatTile label={t("mstate_overdue")} value={fmt.num(count("overdue"))} tone={count("overdue") ? "bad" : "neutral"} /></li>
        <li><StatTile label={t("mstate_due_soon")} value={fmt.num(count("due_soon"))} tone={count("due_soon") ? "warn" : "neutral"} /></li>
        <li><StatTile label={t("mstate_ok")} value={fmt.num(count("ok"))} tone="ok" /></li>
        <li><StatTile label={t("mstate_never")} value={fmt.num(count("never"))} /></li>
        <li className="col-span-2 md:col-span-1"><StatTile label={t("complianceYear")} value={rate === null ? "—" : fmt.pct(rate)} hint={t("visitsYear", { count: yearLogs.length })} tone={rate !== null && rate < 0.8 ? "warn" : "neutral"} /></li>
      </ul>
      <Container title={t("stationGrid")} description={t("stationGridHint")}>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 lg:grid-cols-6">
          {byStation.map(([code, list]) => {
            const worst = worstState(list.map((s) => s.state))!;
            const on = station === code;
            return (
              <li key={code}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => set("station", on ? "" : code)}
                  aria-label={t("stationTile", { station: infra.place(code).label, state: t(`mstate_${worst}`), count: list.length })}
                  className={clsx("flex w-full flex-col gap-2 overflow-hidden rounded-xl border bg-surface p-3 text-start shadow-card transition-colors", on ? "border-accent ring-1 ring-accent" : "border-line hover:border-accent/60")}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={clsx("truncate text-sm font-semibold text-fg", infra.place(code).short === code && "font-mono")}>{infra.place(code).short}</span>
                    <span aria-hidden className="size-2.5 rounded-full" style={{ background: STATE_FILL[worst] }} />
                  </span>
                  <span className="truncate text-xs text-fg-muted">{infra.place(code).name}</span>
                  <span aria-hidden className="flex h-2 gap-0.5">
                    {[...list].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]).map((s) => (
                      <span key={s.id} className="h-full flex-1 rounded-sm" style={{ background: STATE_FILL[s.state] }} />
                    ))}
                  </span>
                  <span className="text-xs text-fg-muted">{t(`mstate_${worst}`)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </Container>
      <Container
        title={t("schedulesTitle")}
        description={t("scheduleCount", { count: shown.length })}
        actions={
          <>
            <Select width="auto" aria-label={t("filterStation")} value={station} onChange={(e) => set("station", e.target.value)} options={[{ value: "", label: t("anyStation") }, ...byStation.map(([c]) => ({ value: c, label: infra.place(c).label }))]} />
            <Select width="auto" aria-label={t("filterState")} value={state} onChange={(e) => set("state", e.target.value)} options={[{ value: "", label: t("anyState") }, ...MAINTENANCE_STATES.map((s) => ({ value: s, label: t(`mstate_${s}`) }))]} />
          </>
        }
        flush
      >
        {shown.length === 0 ? (
          <EmptyState title={t("noMatchTitle")} description={t("noMatchBody")} />
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((s) => (
              <ScheduleRow key={s.id} schedule={s} todayDay={todayDay} />
            ))}
          </ul>
        )}
      </Container>
      <Container title={t("complianceTitle")} description={t("complianceDescription")}>
        <ComplianceHeat schedules={schedules} />
      </Container>
    </div>
  );
}

function ScheduleRow({ schedule: s, todayDay }: { schedule: Schedule; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const infra = useInfrastructure();
  const perms = usePermissionsFor();
  const [marking, setMarking] = useState(false);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-3 md:grid-cols-[minmax(0,1.4fr)_7rem_10rem_minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        <Link to={`${base}/maintenance/${encodeURIComponent(s.id)}`} className="block truncate text-sm font-medium text-fg hover:underline">
          {s.title}
        </Link>
        <span className="text-xs text-fg-muted">
          {infra.place(placeKey(s)).label}
          {s.asset_id && <> · {infra.asset(s.asset_id).label}</>} · {t("everyN", { count: s.every, unit: t(`unit_${s.unit}`, { count: s.every }) })}
        </span>
      </div>
      <span className="justify-self-end md:justify-self-start">
        <MaintenanceStateBadge state={s.state} />
      </span>
      <span className={clsx("text-sm", s.state === "overdue" ? "font-medium text-bad" : "text-fg-muted")}>
        {s.next_due ? dueText(t, s.next_due, todayDay) : t("neverDone")}
        {s.last_done && <span className="block text-xs text-fg-subtle">{t("lastDoneOn", { date: fmt.day(s.last_done) })}</span>}
      </span>
      <span className="hidden min-w-0 text-sm md:block">{s.default_assignee ? <PersonLabel email={s.default_assignee} /> : <span className="text-fg-subtle">{t("unassigned")}</span>}</span>
      <span className="col-span-2 flex flex-wrap gap-2 md:col-span-1 md:justify-end">
        {perms.can("planner.maintenance.record") && (
          <>
            <TaskButton schedule={s} />
            <Button size="sm" onClick={() => setMarking(true)}>
              <CheckCircle2 aria-hidden className="size-4" />
              {t("markDone")}
            </Button>
          </>
        )}
      </span>
      {marking && <MarkDoneDialog schedule={s} onClose={() => setMarking(false)} />}
    </li>
  );
}

/** Opens the schedule's task, or creates it from the checklist when there is none. */
export function TaskButton({ schedule: s }: { schedule: Schedule }) {
  const t = usePT();
  const make = useScheduleTask();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const base = useCurrentApp()?.basePath ?? "/planner";
  if (s.open_task_id)
    return (
      <Link to={`${base}/tasks/${encodeURIComponent(s.open_task_id)}`} className={linkButtonClass("link")}>
        {t("openTask")}
      </Link>
    );
  return (
    <Button
      size="sm"
      variant="ghost"
      loading={make.isPending}
      onClick={() =>
        make.mutate(s.id, {
          onSuccess: (task) => {
            notify({ type: "success", header: t("taskCreated", { title: task.title }) });
            navigate(`tasks/${encodeURIComponent(task.id)}`);
          },
          onError: (e) => notify({ type: "error", header: t("createTaskFailed"), content: e.message }),
        })
      }
    >
      <CalendarPlus aria-hidden className="size-4" />
      {t("createTask")}
    </Button>
  );
}
