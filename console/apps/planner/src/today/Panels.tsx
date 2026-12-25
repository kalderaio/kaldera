import { clsx } from "clsx";
import { Link } from "react-router";
import { CircleCheck, Compass } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Container, EmptyState } from "@kalderaio/ui";
import type { Plan, Schedule } from "../api/schemas";
import { STATE_RANK } from "../model/maintenance";
import { planCompletion, planHealth } from "../model/plans";
import { loadLevel, loadRatio, type WeekLoad } from "../model/workload";
import { Meter } from "../shared/bits";
import { dueText, fmt, usePT } from "../shared/text";
import { useToday } from "../shared/usePlanner";
import { MaintenanceStateBadge } from "../maintenance/StateBadge";

export function MyWeekLoad({ load }: { load: WeekLoad }) {
  const t = usePT();
  const level = loadLevel(load);
  const tone = level === "over" ? "bad" : level === "full" ? "warn" : "ok";
  return (
    <Container title={t("myLoadTitle")}>
      <div className="flex items-baseline justify-between gap-2">
        <span className={clsx("type-figure text-2xl", tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-fg")}>{t("hoursShort", { hours: fmt.hours(load.hours) })}</span>
        <span className="text-sm text-fg-muted">{t("ofCapacity", { hours: fmt.hours(load.capacity) })}</span>
      </div>
      <div className="mt-2">
        <Meter value={Math.min(1, loadRatio(load))} tone={tone} label={t("myLoadTitle")} />
      </div>
      <p className="mt-2 text-xs text-fg-muted">{t(`load_${level}`)}</p>
    </Container>
  );
}

export function MaintenanceDue({ schedules }: { schedules: Schedule[] }) {
  const t = usePT();
  const todayDay = useToday();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const due = schedules.filter((s) => s.state !== "ok").sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (a.next_due ?? "").localeCompare(b.next_due ?? ""));
  return (
    <Container title={t("maintenanceDueTitle")} actions={<Link to={`${base}/maintenance`} className="text-sm text-link hover:underline">{t("openMaintenance")}</Link>} flush>
      {due.length === 0 ? (
        <EmptyState icon={CircleCheck} tone="ok" title={t("maintenanceClearTitle")} description={t("maintenanceClearBody")} />
      ) : (
        <ul className="divide-y divide-line">
          {due.slice(0, 6).map((s) => (
            <li key={s.id}>
              <Link to={`${base}/maintenance/${encodeURIComponent(s.id)}`} className="flex items-center gap-3 px-5 py-2.5 hover:bg-surface-2/60">
                <span className="w-12 shrink-0 font-mono text-xs font-semibold text-fg">{s.station}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-fg">{s.title}</span>
                  <span className="text-xs text-fg-muted">{s.next_due ? dueText(t, s.next_due, todayDay) : t("neverDone")}</span>
                </span>
                <MaintenanceStateBadge state={s.state} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {due.length > 6 && <p className="border-t border-line px-5 py-2 text-xs text-fg-muted">{t("moreItems", { count: due.length - 6 })}</p>}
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
          {active.map((p) => {
            const h = planHealth(p, todayDay);
            return (
              <li key={p.id}>
                <Link data-compact to={`${base}/plans/${encodeURIComponent(p.id)}`} className="flex w-full flex-col items-stretch px-5 py-3 hover:bg-surface-2/60">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-fg">{p.title}</span>
                    <span className={clsx("shrink-0 text-xs font-medium", h === "late" ? "text-bad" : h === "at_risk" ? "text-warn" : "text-fg-muted")}>{h === "none" ? t(`planStatus_${p.status}`) : t(`health_${h}`)}</span>
                  </span>
                  <span className="mt-1.5 flex items-center gap-2">
                    <Meter value={planCompletion(p)} tone={HEALTH_TONE[h]} label={t("planProgress", { done: p.progress.done, total: p.progress.tasks })} />
                    <span className="shrink-0 text-xs tabular-nums text-fg-muted">{t("tasksDoneShort", { done: p.progress.done, total: p.progress.tasks })}</span>
                  </span>
                  <span className="mt-1 block text-xs text-fg-muted">{t("dateRange", { from: fmt.day(p.start), to: fmt.day(p.end) })}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Container>
  );
}
