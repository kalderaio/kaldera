import { clsx } from "clsx";
import { useState } from "react";
import { Link } from "react-router";
import { Bell, CircleCheck, ClipboardCheck, Compass, Plus } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Container, EmptyState, IconButton } from "@openkaldera/ui";
import { useNotifications } from "../api/client";
import type { Plan, Schedule, Task } from "../api/schemas";
import { NoteLink, noteText } from "../inbox/note";
import { MarkDoneDialog } from "../maintenance/MaintenanceDialogs";
import { weekDays } from "../model/dates";
import { STATE_RANK } from "../model/maintenance";
import { awaitingReview, planCompletion, planHealth } from "../model/plans";
import { isOverdue } from "../model/tasks";
import { loadLevel, loadRatio, type WeekLoad } from "../model/workload";
import { Avatar, Meter, STATUS_FILL } from "../shared/bits";
import { placeKey, useInfrastructure } from "../shared/infrastructure";
import { useTaskActions } from "../shared/taskActions";
import { dueText, fmt, usePT } from "../shared/text";
import { useMe, usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";

/** Plans to review and unread messages: what others cannot go on without. */
export function Waiting({ plans }: { plans: Plan[] }) {
  const t = usePT();
  const me = useMe();
  const perms = usePermissionsFor();
  const people = usePeople();
  const inbox = useNotifications();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const reviews = perms.can("planner.plans.approve") ? awaitingReview(plans, me) : [];
  const unread = (inbox.data?.notifications ?? []).filter((n) => !n.read && !reviews.some((p) => p.id === n.plan_id));
  if (reviews.length + unread.length === 0) return null;
  return (
    <Container title={t("waitingForYou")} actions={<Link to={`${base}/inbox`} className="text-sm text-link hover:underline">{t("navInbox")}</Link>} flush>
      <ul className="divide-y divide-line text-sm">
        {reviews.map((p) => (
          <li key={p.id}>
            <Link to={`${base}/plans/${encodeURIComponent(p.id)}`} className="flex items-center gap-2 px-4 py-2 text-fg hover:bg-surface-2/60">
              <ClipboardCheck aria-hidden className="size-4 shrink-0 text-warn" />
              <span className="min-w-0">{t("reviewPlan", { title: p.title })}</span>
            </Link>
          </li>
        ))}
        {unread.slice(0, 3).map((n) => (
          <li key={n.id}>
            <NoteLink note={n} className="flex items-center gap-2 px-4 py-2 text-fg hover:bg-surface-2/60">
              {n.by ? <Avatar email={n.by} size="xs" decorative /> : <Bell aria-hidden className="mx-1 size-4 shrink-0 text-accent" />}
              <span className="min-w-0">{noteText(t, n, people.nameOf)}</span>
            </NoteLink>
          </li>
        ))}
      </ul>
    </Container>
  );
}

/** The week in seven small columns, over one's planned hours. */
export function WeekPanel({ tasks, load, todayDay }: { tasks: Task[]; load?: WeekLoad; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const perms = usePermissionsFor();
  const { add } = useTaskActions();
  const days = weekDays(todayDay).map((d) => ({ d, list: tasks.filter((x) => x.due === d) }));
  const max = Math.max(4, ...days.map((x) => x.list.length));
  const level = load && loadLevel(load);
  const tone = level === "over" ? "bad" : level === "full" ? "warn" : "ok";
  return (
    <Container title={t("weekTitle")}>
      <ol className="-mx-1 grid grid-cols-7 gap-1">
        {days.map(({ d, list }) => {
          const late = list.filter((x) => isOverdue(x, todayDay)).length;
          const isToday = d === todayDay;
          return (
            <li key={d} className={clsx("group relative min-w-0 rounded-md text-center text-xs", isToday && "bg-accent-soft ring-1 ring-accent/40")}>
              <Link data-compact to={`${base}/tasks/calendar?cal=week&day=${d}`} aria-label={t("weekDayLabel", { date: fmt.weekdayLong(d), count: list.length, late })} className="flex flex-col items-center gap-0.5 rounded-md px-0.5 py-1 hover:bg-surface-2">
                <span className={isToday ? "font-medium text-accent" : "text-fg-muted"}>{fmt.weekday(d)}</span>
                <span aria-hidden className="flex h-9 w-full max-w-7 flex-col-reverse overflow-hidden rounded bg-surface-2">
                  {(["done", "in_progress", "blocked", "todo"] as const).map((s) => {
                    const n = list.filter((x) => x.status === s).length;
                    return n > 0 && <span key={s} style={{ height: `${(n / max) * 100}%`, background: STATUS_FILL[s] }} />;
                  })}
                </span>
                <span className={clsx("tabular-nums", late ? "font-semibold text-bad" : list.length ? "text-fg" : "text-fg-muted")}>{list.length}</span>
              </Link>
              {d >= todayDay && perms.can("planner.tasks.create") && (
                <button type="button" onClick={() => add({ due: d })} aria-label={t("addOnDay", { date: fmt.weekdayLong(d) })} className="absolute inset-x-0 top-6 mx-auto inline-flex size-6 items-center justify-center rounded-full border border-line bg-surface text-fg opacity-0 shadow-xs focus-visible:opacity-100 group-hover:opacity-100">
                  <Plus aria-hidden className="size-3.5" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {load && level && (
        <div className="mt-3">
          <div className="mb-1.5 flex items-baseline gap-1.5 text-sm">
            <span className={clsx("font-semibold tabular-nums", tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-fg")}>{t("hoursShort", { hours: fmt.hours(load.hours) })}</span>
            <span className="text-fg-muted">{t("ofCapacity", { hours: fmt.hours(load.capacity) })}</span>
          </div>
          <Meter value={Math.min(1, loadRatio(load))} tone={tone} label={t("myLoadTitle")} />
          <p className="mt-1.5 text-xs text-fg-muted">{t(`load_${level}`)}</p>
        </div>
      )}
    </Container>
  );
}

export function MaintenanceDue({ schedules }: { schedules: Schedule[] }) {
  const t = usePT();
  const todayDay = useToday();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const infra = useInfrastructure();
  const perms = usePermissionsFor();
  const [marking, setMarking] = useState<Schedule | null>(null);
  const due = schedules.filter((s) => s.state !== "ok").sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (a.next_due ?? "").localeCompare(b.next_due ?? ""));
  return (
    <Container title={t("maintenanceDueTitle")} actions={<Link to={`${base}/maintenance`} className="text-sm text-link hover:underline">{t("openMaintenance")}</Link>} flush>
      {due.length === 0 ? (
        <EmptyState icon={CircleCheck} tone="ok" title={t("maintenanceClearTitle")} description={t("maintenanceClearBody")} />
      ) : (
        <ul className="divide-y divide-line">
          {due.slice(0, 5).map((s) => (
            <li key={s.id} className="flex items-center gap-2 pe-2 hover:bg-surface-2/60">
              <Link to={`${base}/maintenance/${encodeURIComponent(s.id)}`} className="min-w-0 flex-1 py-1.5 ps-4">
                <span className="block truncate text-sm text-fg">{t("maintenanceDueChip", { station: infra.place(placeKey(s)).short, title: s.title })}</span>
                <span className={clsx("block text-xs", s.state === "overdue" ? "font-medium text-bad" : s.state === "due_soon" ? "text-warn" : "text-fg-muted")}>{s.next_due ? dueText(t, s.next_due, todayDay) : t("neverDone")}</span>
              </Link>
              {perms.can("planner.maintenance.record") && <IconButton icon={CircleCheck} label={t("markVisitDone", { title: s.title, station: infra.place(placeKey(s)).short })} onClick={() => setMarking(s)} />}
            </li>
          ))}
        </ul>
      )}
      {due.length > 5 && <p className="border-t border-line px-4 py-1.5 text-xs text-fg-muted">{t("moreItems", { count: due.length - 5 })}</p>}
      {marking && <MarkDoneDialog schedule={marking} onClose={() => setMarking(null)} />}
    </Container>
  );
}

const HEALTH_TONE = { on_track: "ok", at_risk: "warn", late: "bad", none: "info" } as const;

export function ActivePlans({ plans, todayDay }: { plans: Plan[]; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const active = plans.filter((p) => p.status === "in_progress" || p.status === "approved" || p.status === "proposed").sort((a, b) => a.start.localeCompare(b.start));
  return (
    <Container title={t("activePlansTitle")} actions={<Link to={`${base}/plans`} className="text-sm text-link hover:underline">{t("openPlans")}</Link>} flush>
      {active.length === 0 ? (
        <EmptyState icon={Compass} title={t("noActivePlansTitle")} description={t("noActivePlansBody")} />
      ) : (
        <ul className="divide-y divide-line">
          {active.slice(0, 5).map((p) => {
            const h = planHealth(p, todayDay);
            return (
              <li key={p.id}>
                <Link data-compact to={`${base}/plans/${encodeURIComponent(p.id)}`} className="flex w-full flex-col items-stretch px-4 py-2 hover:bg-surface-2/60">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-fg">{p.title}</span>
                    <span className={clsx("shrink-0 text-xs font-medium", h === "late" ? "text-bad" : h === "at_risk" ? "text-warn" : "text-fg-muted")}>{h === "none" ? t(`planStatus_${p.status}`) : t(`health_${h}`)}</span>
                  </span>
                  <span className="mt-1 flex items-center gap-2">
                    <Meter value={planCompletion(p)} tone={HEALTH_TONE[h]} label={t("planProgress", { done: p.progress.done, total: p.progress.tasks })} />
                    <span className="shrink-0 text-xs tabular-nums text-fg-muted">{t("tasksDoneShort", { done: p.progress.done, total: p.progress.tasks })}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Container>
  );
}
