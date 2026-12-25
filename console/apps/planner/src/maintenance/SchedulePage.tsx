import { clsx } from "clsx";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { BookCheck, Check, CheckCircle2, Clock, Pencil, Trash2, X } from "lucide-react";
import { useAppNavigate, useCurrentApp, useNotify } from "@kalderaio/app-sdk";
import { Button, ConfirmDialog, Container, EmptyState, ErrorState, Loading, StatTile } from "@kalderaio/ui";
import { useDeleteSchedule, useSchedule } from "../api/client";
import type { Schedule } from "../api/schemas";
import { complianceByMonth, complianceRate } from "../model/maintenance";
import { PersonLabel } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { InfraLinks, placeKey, useInfrastructure } from "../shared/infrastructure";
import { dueText, fmt, usePT } from "../shared/text";
import { usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";
import { MarkDoneDialog, ScheduleDialog } from "./MaintenanceDialogs";
import { TaskButton } from "./MaintenancePage";
import { MaintenanceStateBadge } from "./StateBadge";

export function SchedulePage() {
  const t = usePT();
  const { id = "" } = useParams();
  const q = useSchedule(id);
  if (q.isPending) return <PlannerPage title={t("scheduleTitle")}><Loading /></PlannerPage>;
  if (q.isError)
    return (
      <PlannerPage title={t("scheduleTitle")}>
        {(q.error as { status?: number }).status === 404 ? <EmptyState headingLevel={2} title={t("scheduleGoneTitle")} description={t("scheduleGoneBody")} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </PlannerPage>
    );
  return <Detail schedule={q.data} />;
}

function Detail({ schedule: s }: { schedule: Schedule }) {
  const t = usePT();
  const todayDay = useToday();
  const infra = useInfrastructure();
  const place = infra.place(placeKey(s));
  const people = usePeople();
  const perms = usePermissionsFor();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const del = useDeleteSchedule();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [marking, setMarking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const rate = complianceRate(s.log);
  const months = complianceByMonth(s.log, todayDay, 12);
  return (
    <PlannerPage
      title={t("scheduleHeading", { title: s.title, station: place.short })}
      description={s.asset_id ? `${place.label} · ${infra.asset(s.asset_id).label}` : place.label}
     
      actions={
        <>
          {perms.can("planner.maintenance.record") && (
            <>
              <TaskButton schedule={s} />
              <Button variant="primary" onClick={() => setMarking(true)}>
                <CheckCircle2 aria-hidden className="size-4" />
                {t("markDone")}
              </Button>
            </>
          )}
          {perms.can("planner.maintenance.update") && (
            <>
              <Button onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="size-4" />
                {t("edit")}
              </Button>
              <Button variant="danger" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden className="size-4" />
                {t("delete")}
              </Button>
            </>
          )}
        </>
      }
    >
      <ul aria-label={t("scheduleSummary")} className="mb-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 md:grid-cols-4">
        <li><StatTile label={t("state")} value={<MaintenanceStateBadge state={s.state} />} hint={t("everyN", { count: s.every, unit: t(`unit_${s.unit}`, { count: s.every }) })} /></li>
        <li><StatTile label={t("nextDue")} value={s.next_due ? fmt.day(s.next_due) : "—"} hint={s.next_due ? dueText(t, s.next_due, todayDay) : t("neverDone")} tone={s.state === "overdue" ? "bad" : s.state === "due_soon" ? "warn" : "neutral"} /></li>
        <li><StatTile label={t("lastDone")} value={s.last_done ? fmt.day(s.last_done) : "—"} hint={s.log[0] ? people.nameOf(s.log[0].by) : undefined} /></li>
        <li><StatTile label={t("onTime")} value={rate === null ? "—" : fmt.pct(rate)} hint={t("visitsCount", { count: s.log.length })} tone={rate !== null && rate < 0.8 ? "warn" : "neutral"} /></li>
      </ul>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Container title={t("complianceTitle")} description={t("scheduleComplianceHint")}>
            <ol aria-label={t("complianceTitle")} className="grid grid-cols-12 gap-1">
              {months.map((m) => (
                <li key={m.month} className="flex flex-col items-center gap-1">
                  <span
                    title={`${fmt.month(m.month)}: ${m.done ? t("complianceCell", { onTime: m.onTime, done: m.done }) : t("complianceNone")}`}
                    className={clsx("h-8 w-full rounded-sm", !m.done ? "bg-surface-2" : m.onTime === m.done ? "bg-ok/70" : m.onTime > 0 ? "bg-warn/60" : "bg-bad/70")}
                  >
                    <span className="sr-only">{`${fmt.month(m.month)}: ${m.done ? t("complianceCell", { onTime: m.onTime, done: m.done }) : t("complianceNone")}`}</span>
                  </span>
                  <span aria-hidden className="text-xs text-fg-muted">{fmt.monthShort(m.month)}</span>
                </li>
              ))}
            </ol>
          </Container>
          <Container title={t("visitHistory")} flush>
            {s.log.length === 0 ? (
              <EmptyState icon={Clock} title={t("noVisitsTitle")} description={t("noVisitsBody")} />
            ) : (
              <ol className="divide-y divide-line">
                {s.log.map((l) => (
                  <li key={l.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-sm font-medium text-fg">{fmt.dayYear(l.day)}</span>
                      <span className={clsx("text-xs font-medium", l.on_time ? "text-ok" : "text-warn")}>{l.on_time ? t("visitOnTime") : t("visitLate", { due: l.due ? fmt.day(l.due) : "—" })}</span>
                      <span className="text-xs text-fg-muted">{people.nameOf(l.by)}</span>
                      {l.task_id && <Link to={`${base}/tasks/${encodeURIComponent(l.task_id)}`} className="text-xs text-link hover:underline">{t("viaTask")}</Link>}
                      <RegistryStatus status={l.registry_status} />
                    </div>
                    {l.notes && <p className="mt-1 text-sm text-fg-muted">{l.notes}</p>}
                    {l.results.length > 0 && (
                      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                        {l.results.map((r) => (
                          <li key={r.text} className={clsx("inline-flex items-center gap-1 text-xs", r.ok ? "text-fg-muted" : "font-medium text-bad")}>
                            {r.ok ? <Check aria-label={t("passed")} className="size-3.5 text-ok" /> : <X aria-label={t("failed")} className="size-3.5" />}
                            {r.text}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Container>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Container title={t("checklistTemplate")}>
            {s.checklist.length ? (
              <ul className="flex list-disc flex-col gap-1 ps-5 text-sm text-fg">
                {s.checklist.map((c) => <li key={c}>{c}</li>)}
              </ul>
            ) : (
              <p className="text-sm text-fg-subtle">{t("noChecklist")}</p>
            )}
          </Container>
          <Container title={t("details")}>
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-2 text-sm">
              <dt className="text-fg-muted">{t("schedulePlace")}</dt>
              <dd><InfraLinks refs={[s.station ? infra.station(s.station) : infra.site(s.site_id)]} /></dd>
              <dt className="text-fg-muted">{t("scheduleEquipment")}</dt>
              <dd>{s.asset_id ? <InfraLinks refs={[infra.asset(s.asset_id)]} /> : <span className="text-fg-subtle">{t("wholePlace")}</span>}</dd>
              <dt className="text-fg-muted">{t("workType")}</dt>
              <dd>{t(`workType_${s.work_type}`)}</dd>
              <dt className="text-fg-muted">{t("autoOpen")}</dt>
              <dd>{s.auto_open_days ? t("autoOpenDays", { count: s.auto_open_days }) : t("autoOpenOff")}</dd>
              <dt className="text-fg-muted">{t("defaultAssignee")}</dt>
              <dd>{s.default_assignee ? <PersonLabel email={s.default_assignee} /> : t("unassigned")}</dd>
              <dt className="text-fg-muted">{t("fieldEstimate")}</dt>
              <dd>{t("hoursShort", { hours: fmt.hours(s.estimate_hours) })}</dd>
            </dl>
          </Container>
        </div>
      </div>
      {marking && <MarkDoneDialog schedule={s} onClose={() => setMarking(false)} />}
      {editing && <ScheduleDialog schedule={s} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t("deleteScheduleTitle", { title: s.title, station: place.short })}
        description={t("deleteScheduleBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(s.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("scheduleDeleted") });
              navigate("maintenance");
            },
          })
        }
      />
    </PlannerPage>
  );
}

/** Whether the visit also went into the registry's maintenance record of the place or equipment. */
function RegistryStatus({ status }: { status: Schedule["log"][number]["registry_status"] }) {
  const t = usePT();
  if (status === "skipped") return null;
  return (
    <span className={clsx("inline-flex items-center gap-1 text-xs", status === "recorded" ? "text-ok" : "text-fg-muted")} title={t(`registryHint_${status}`)}>
      <BookCheck aria-hidden className="size-3.5" />
      {t(`registry_${status}`)}
    </span>
  );
}
