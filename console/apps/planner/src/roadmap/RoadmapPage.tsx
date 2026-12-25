import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Diamond, Map as MapIcon } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Checkbox, Container, EmptyState, ErrorState, Loading, StatTile } from "@kalderaio/ui";
import { usePlans, useTasks } from "../api/client";
import type { Plan, Task } from "../api/schemas";
import { addDays, daysBetween } from "../model/dates";
import { planCompletion, planHealth, slipDays, timelineRange } from "../model/plans";
import { Gantt, GanttLegend, type GanttRow, type GanttTone } from "../shared/Gantt";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { useToday } from "../shared/usePlanner";
import { PlanStatusBadge } from "../plans/status";

const HEALTH_TONE: Record<ReturnType<typeof planHealth>, GanttTone> = { on_track: "ok", at_risk: "warn", late: "bad", none: "muted" };

/** A cross-plan dependency: a task in one plan waits for a task in another. */
type Link_ = { from: Task; to: Task; fromPlan: Plan; toPlan: Plan };

/**
 * Every survey plan on one timeline: the portfolio view. Bars show each plan against its approved baseline, coloured by
 * health; milestones sit on their own rows; arrows join plans whose tasks wait on each other.
 */
export function RoadmapPage() {
  const t = usePT();
  const plans = usePlans();
  const tasks = useTasks();
  const [closed, setClosed] = useState(false);
  return (
    <PlannerPage title={t("roadmapTitle")} description={t("roadmapDescription")} workspace toolbar={<Checkbox checked={closed} onChange={setClosed}>{t("roadmapShowClosed")}</Checkbox>}>
      {plans.isPending || tasks.isPending ? (
        <Loading />
      ) : plans.isError || tasks.isError ? (
        <div className="p-5"><ErrorState error={plans.error ?? tasks.error} onRetry={() => (plans.refetch(), tasks.refetch())} /></div>
      ) : (
        <Roadmap plans={plans.data.filter((p) => closed || (p.status !== "cancelled" && p.status !== "done"))} tasks={tasks.data} />
      )}
    </PlannerPage>
  );
}

function Roadmap({ plans, tasks }: { plans: Plan[]; tasks: Task[] }) {
  const t = usePT();
  const todayDay = useToday();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const byPlan = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);
  const taskById = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks]);
  const links = useMemo(() => {
    const out: Link_[] = [];
    for (const x of tasks) {
      const fromPlan = byPlan.get(x.plan_id);
      if (!fromPlan) continue;
      for (const d of x.depends_on) {
        const dep = taskById.get(d);
        const toPlan = dep && byPlan.get(dep.plan_id);
        if (dep && toPlan && toPlan.id !== fromPlan.id) out.push({ from: x, to: dep, fromPlan, toPlan });
      }
    }
    return out;
  }, [tasks, byPlan, taskById]);
  const milestones = useMemo(
    () => tasks.filter((x) => x.milestone && x.due && byPlan.has(x.plan_id)).sort((a, b) => a.due!.localeCompare(b.due!)),
    [tasks, byPlan],
  );
  const rows = useMemo(() => {
    const sorted = [...plans].sort((a, b) => a.start.localeCompare(b.start));
    const out: GanttRow[] = [];
    for (const p of sorted) {
      const h = planHealth(p, todayDay);
      out.push({
        id: p.id,
        label: p.title,
        sublabel: `${t(`planStatus_${p.status}`)} · ${fmt.pct(planCompletion(p))}`,
        from: p.start,
        to: p.end,
        tone: p.status === "done" ? "ok" : p.status === "draft" || p.status === "proposed" || p.status === "cancelled" ? "muted" : HEALTH_TONE[h],
        progress: planCompletion(p),
        href: `${base}/plans/${encodeURIComponent(p.id)}`,
        deps: [...new Set(links.filter((l) => l.fromPlan.id === p.id).map((l) => l.toPlan.id))],
        baseline: p.baseline_start && p.baseline_end ? { from: p.baseline_start, to: p.baseline_end } : null,
        status: t(`planStatus_${p.status}`),
      });
      for (const m of milestones.filter((x) => x.plan_id === p.id))
        out.push({
          id: m.id,
          label: m.title,
          sublabel: p.title,
          from: m.due!,
          to: m.due!,
          tone: m.status === "done" ? "ok" : m.due! < todayDay ? "bad" : "accent",
          milestone: true,
          href: `${base}/tasks/${encodeURIComponent(m.id)}`,
          status: t(`status_${m.status}`),
        });
    }
    return out;
  }, [plans, milestones, links, todayDay, t, base]);
  if (plans.length === 0) return <div className="p-5"><EmptyState headingLevel={2} icon={MapIcon} title={t("roadmapEmptyTitle")} description={t("roadmapEmptyBody")} /></div>;
  const range = timelineRange(rows.map((r) => ({ from: r.from, to: r.to })), todayDay, 7);
  const active = plans.filter((p) => p.status === "approved" || p.status === "in_progress");
  const troubled = active.filter((p) => planHealth(p, todayDay) === "late" || planHealth(p, todayDay) === "at_risk").length;
  const soon = milestones.filter((m) => m.status !== "done" && m.due! >= todayDay && m.due! <= addDays(todayDay, 30));
  const slip = active.reduce((n, p) => n + Math.max(0, slipDays(p)), 0);
  return (
    <div className="flex flex-col gap-4 p-3 sm:p-4">
      <ul aria-label={t("roadmapSummary")} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <li><StatTile label={t("roadmapActive")} value={fmt.num(active.length)} hint={t("roadmapPlansShown", { count: plans.length })} /></li>
        <li><StatTile label={t("roadmapTrouble")} value={fmt.num(troubled)} tone={troubled ? "warn" : "ok"} /></li>
        <li><StatTile label={t("roadmapMilestones")} value={fmt.num(soon.length)} hint={soon[0] ? t("roadmapNext", { title: soon[0].title, when: fmt.day(soon[0].due!) }) : undefined} /></li>
        <li><StatTile label={t("roadmapSlip")} value={t("slipValue", { days: slip })} tone={slip > 0 ? "warn" : "neutral"} /></li>
      </ul>
      <section aria-label={t("roadmapTimeline")} className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
        <div className="border-b border-line px-4 py-2.5">
          <GanttLegend
            items={[
              { tone: "ok", text: t("health_on_track") },
              { tone: "warn", text: t("health_at_risk") },
              { tone: "bad", text: t("health_late") },
              { tone: "muted", text: t("roadmapNotStarted") },
              { tone: "baseline", text: t("baseline") },
              { tone: "milestone", text: t("legendMilestone") },
              { tone: "today", text: t("today") },
            ]}
          />
        </div>
        <Gantt rows={rows} range={range} todayDay={todayDay} label={t("roadmapTimeline")} />
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Container title={t("roadmapUpcoming")} flush>
          {milestones.filter((m) => m.status !== "done").length === 0 ? (
            <p className="px-5 py-4 text-sm text-fg-subtle">{t("roadmapNoMilestones")}</p>
          ) : (
            <ol className="divide-y divide-line">
              {milestones.filter((m) => m.status !== "done").slice(0, 10).map((m) => {
                const late = m.due! < todayDay;
                return (
                  <li key={m.id} className="flex items-center gap-3 px-5 py-2.5">
                    <Diamond aria-hidden className={`size-4 shrink-0 ${late ? "text-bad" : "text-accent"}`} />
                    <span className="min-w-0 flex-1">
                      <Link to={`${base}/tasks/${encodeURIComponent(m.id)}`} className="block truncate text-sm font-medium text-link hover:underline">{m.title}</Link>
                      <span className="block truncate text-xs text-fg-muted">{byPlan.get(m.plan_id)?.title}</span>
                    </span>
                    <span className={`shrink-0 text-sm tabular-nums ${late ? "font-medium text-bad" : "text-fg-muted"}`}>
                      {late ? t("dueOverdue", { count: daysBetween(m.due!, todayDay) }) : fmt.day(m.due!)}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </Container>
        <Container title={t("roadmapCrossDeps")} description={t("roadmapCrossDepsHint")} flush>
          {links.length === 0 ? (
            <p className="px-5 py-4 text-sm text-fg-subtle">{t("roadmapNoCrossDeps")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {links.map((l) => (
                <li key={`${l.from.id}-${l.to.id}`} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-5 py-2.5 text-sm">
                  <span className="min-w-0">
                    <Link to={`${base}/tasks/${encodeURIComponent(l.to.id)}`} className="block truncate text-link hover:underline">{l.to.title}</Link>
                    <span className="flex items-center gap-1.5 truncate text-xs text-fg-muted"><PlanStatusBadge status={l.toPlan.status} /> {l.toPlan.title}</span>
                  </span>
                  <ArrowRight aria-label={t("roadmapBlocks")} className="size-4 text-fg-muted" />
                  <span className="min-w-0">
                    <Link to={`${base}/tasks/${encodeURIComponent(l.from.id)}`} className="block truncate text-link hover:underline">{l.from.title}</Link>
                    <span className="block truncate text-xs text-fg-muted">{l.fromPlan.title}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Container>
      </div>
    </div>
  );
}
