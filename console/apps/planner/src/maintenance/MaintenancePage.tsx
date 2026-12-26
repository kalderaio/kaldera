import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { CalendarPlus, CheckCircle2, ClipboardList, Grid3x3, Plus, Wrench } from "lucide-react";
import { useAppNavigate, useCurrentApp, useNotify } from "@openkaldera/app-sdk";
import { Button, buttonClass, Container, EmptyState, ErrorState, errorSummary, ListFilter, Loading, Pager, SegmentedControl, textMatches, usePaged } from "@openkaldera/ui";
import { useScheduleTask, useSchedules } from "../api/client";
import type { Schedule } from "../api/schemas";
import { MAINTENANCE_STATES, type MaintenanceState } from "../model/domain";
import { complianceRate, STATE_RANK, worstState } from "../model/maintenance";
import { addDays } from "../model/dates";
import { Avatar } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { placeKey, useInfrastructure } from "../shared/infrastructure";
import { StatStrip } from "../shared/StatStrip";
import { TaskLink, useTaskActions } from "../shared/taskActions";
import { dueText, fmt, usePT } from "../shared/text";
import { useParam } from "../shared/useParam";
import { usePermissionsFor, useToday } from "../shared/usePlanner";
import { ComplianceHeat } from "./ComplianceHeat";
import { MarkDoneDialog, ScheduleDialog } from "./MaintenanceDialogs";
import { MaintenanceStateBadge, STATE_FILL } from "./StateBadge";

export function MaintenancePage() {
  const t = usePT();
  const q = useSchedules();
  const perms = usePermissionsFor();
  const [view, setView] = useParam("view");
  const [creating, setCreating] = useState(false);
  return (
    <PlannerPage
      title={t("maintenanceTitle")}
      description={t("maintenanceDescription")}
      toolbar={
        <SegmentedControl
          label={t("maintenanceView")}
          value={view === "record" ? "record" : "schedules"}
          onChange={(v) => setView(v === "record" ? v : "")}
          options={[
            { value: "schedules", label: t("viewSchedules"), icon: ClipboardList },
            { value: "record", label: t("viewCompliance"), icon: Grid3x3 },
          ]}
        />
      }
      actions={
        <Button size="sm" variant="primary" onClick={() => setCreating(true)} disabled={!perms.can("planner.maintenance.update")} disabledReason={perms.reason("planner.maintenance.update")}>
          <Plus aria-hidden className="size-4" />
          {t("newSchedule")}
        </Button>
      }
    >
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState headingLevel={2} icon={Wrench} title={t("noSchedulesTitle")} description={t("noSchedulesBody")} />
      ) : view === "record" ? (
        <Container title={t("complianceTitle")} description={t("complianceDescription")}>
          <ComplianceHeat schedules={q.data} />
        </Container>
      ) : (
        <Schedules schedules={q.data} />
      )}
      {creating && <ScheduleDialog onClose={() => setCreating(false)} />}
    </PlannerPage>
  );
}

const byUrgency = (a: Schedule, b: Schedule) => STATE_RANK[a.state] - STATE_RANK[b.state] || (a.next_due ?? "").localeCompare(b.next_due ?? "");

function Schedules({ schedules }: { schedules: Schedule[] }) {
  const t = usePT();
  const todayDay = useToday();
  const infra = useInfrastructure();
  const [station, setStation] = useParam("station");
  const [stateParam, setState] = useParam("state");
  const [query, setQuery] = useState("");
  const state = MAINTENANCE_STATES.find((s) => s === stateParam);
  const yearLogs = schedules.flatMap((s) => s.log).filter((l) => l.day >= addDays(todayDay, -365));
  const rate = complianceRate(yearLogs);
  const places = useMemo(() => {
    const m = new Map<string, Schedule[]>();
    for (const s of schedules) m.set(placeKey(s), [...(m.get(placeKey(s)) ?? []), s]);
    return [...m]
      .map(([key, list]) => ({ key, list: [...list].sort(byUrgency), worst: worstState(list.map((s) => s.state))!, place: infra.place(key) }))
      .sort((a, b) => STATE_RANK[a.worst] - STATE_RANK[b.worst] || a.place.label.localeCompare(b.place.label));
  }, [schedules, infra]);
  const shown = useMemo(
    () => schedules.filter((s) => (!station || placeKey(s) === station) && (!state || s.state === state) && textMatches(query, `${s.title} ${infra.place(placeKey(s)).label}`)).sort(byUrgency),
    [schedules, station, state, query, infra],
  );
  const { rows, pager } = usePaged(shown, `${station}|${state ?? ""}|${query}`);
  const stat = (s: MaintenanceState, tone: "bad" | "warn" | "ok" | "neutral") => {
    const n = schedules.filter((x) => x.state === s).length;
    return { label: t(`mstate_${s}`), value: fmt.num(n), tone: n ? tone : ("neutral" as const), on: state === s, onToggle: () => setState(state === s ? "" : s) };
  };

  return (
    <div className="flex flex-col gap-3">
      <StatStrip
        label={t("maintenanceSummary")}
        stats={[
          stat("overdue", "bad"),
          stat("due_soon", "warn"),
          stat("ok", "ok"),
          stat("never", "neutral"),
          { label: t("complianceYear"), value: rate === null ? "—" : fmt.pct(rate), hint: t("visitsYear", { count: yearLogs.length }), tone: rate !== null && rate < 0.8 ? "warn" : "neutral" },
        ]}
      />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <Container
          title={station ? infra.place(station).label : t("schedulesTitle")}
          description={t("scheduleCount", { count: shown.length })}
          actions={
            <>
              <ListFilter count={schedules.length} value={query} onChange={setQuery} />
              {(station || state) && <Button size="sm" variant="ghost" onClick={() => (setStation(""), setState(""))}>{t("clearFilters")}</Button>}
            </>
          }
          flush
        >
          {shown.length === 0 ? (
            <EmptyState title={t("noMatchTitle")} description={t("noScheduleMatch")} />
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((s) => (
                <ScheduleRow key={s.id} schedule={s} todayDay={todayDay} />
              ))}
            </ul>
          )}
          {shown.length > 25 && <Pager {...pager} noun={t("schedulesTitle").toLowerCase()} />}
        </Container>
        <Container title={t("stationGrid")} className="max-lg:order-first lg:sticky lg:top-0">
          <ul className="-m-1 grid max-h-56 grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-1.5 overflow-y-auto p-1 lg:max-h-[calc(100dvh-14rem)]">
            {places.map(({ key, list, worst, place }) => (
              <li key={key}>
                <button
                  type="button"
                  aria-pressed={station === key}
                  onClick={() => setStation(station === key ? "" : key)}
                  aria-label={t("stationTile", { station: place.label, state: t(`mstate_${worst}`), count: list.length })}
                  title={t("stationTile", { station: place.label, state: t(`mstate_${worst}`), count: list.length })}
                  className={clsx("flex w-full flex-col gap-1 rounded-md border px-2 py-1.5 text-start", station === key ? "border-accent bg-accent-soft ring-1 ring-accent" : "border-line hover:border-accent/60 hover:bg-surface-2/60")}
                >
                  <span className={clsx("truncate text-xs text-fg", worst === "overdue" ? "font-bold" : "font-medium")}>{place.short}</span>
                  <span aria-hidden className="flex h-1.5 gap-0.5">
                    {list.map((s) => (
                      <span key={s.id} className="h-full flex-1 rounded-sm" style={{ background: STATE_FILL[s.state] }} />
                    ))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Container>
      </div>
    </div>
  );
}

function ScheduleRow({ schedule: s, todayDay }: { schedule: Schedule; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const infra = useInfrastructure();
  const perms = usePermissionsFor();
  const [marking, setMarking] = useState(false);
  const place = infra.place(placeKey(s)).label;
  return (
    <li className="@container">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 hover:bg-surface-2/60 @xl:flex-nowrap">
        <div className="min-w-0 flex-1 basis-52">
          <Link to={`${base}/maintenance/${encodeURIComponent(s.id)}`} className="block truncate text-sm font-medium text-fg hover:underline">
            {s.title}
          </Link>
          <span className="block truncate text-xs text-fg-muted">
            {place}
            {s.asset_id && <> · {infra.asset(s.asset_id).label}</>} · {t("everyN", { count: s.every, unit: t(`unit_${s.unit}`, { count: s.every }) })}
          </span>
        </div>
        <span className="w-36 shrink-0"><MaintenanceStateBadge state={s.state} /></span>
        <span className={clsx("w-36 shrink-0 text-sm leading-4", s.state === "overdue" ? "font-medium text-bad" : "text-fg-muted")}>
          {s.next_due ? dueText(t, s.next_due, todayDay) : t("neverDone")}
          {s.last_done && <span className="block text-xs font-normal text-fg-muted">{t("lastDoneOn", { date: fmt.day(s.last_done) })}</span>}
        </span>
        <span className="w-6 shrink-0">{s.default_assignee && <Avatar email={s.default_assignee} size="xs" />}</span>
        {perms.can("planner.maintenance.record") && (
          <span className="flex shrink-0 items-center justify-end gap-1 @3xl:w-72">
            <TaskButton schedule={s} />
            <Button size="sm" onClick={() => setMarking(true)}>
              <CheckCircle2 aria-hidden className="size-4" />
              {t("markDone")}
            </Button>
          </span>
        )}
      </div>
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
  const { canPeek, open } = useTaskActions();
  if (s.open_task_id)
    return (
      <TaskLink id={s.open_task_id} className={buttonClass("ghost", "sm")}>
        {t("openTask")}
      </TaskLink>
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
            if (canPeek) open(task.id);
            else navigate(`tasks/${encodeURIComponent(task.id)}`);
          },
          onError: (e) => notify({ type: "error", header: t("createTaskFailed"), content: errorSummary(e) }),
        })
      }
    >
      <CalendarPlus aria-hidden className="size-4" />
      {t("createTask")}
    </Button>
  );
}
