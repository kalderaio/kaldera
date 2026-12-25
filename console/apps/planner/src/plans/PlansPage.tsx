import { clsx } from "clsx";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ChevronRight, Compass, Plus } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Button, Container, EmptyState, ErrorState, Flashbar, Loading } from "@kalderaio/ui";
import { usePlans } from "../api/client";
import type { Plan } from "../api/schemas";
import { PLAN_STATUSES, type PlanStatus } from "../model/domain";
import { planCompletion, planHealth, riskScore, slipDays, timelineRange } from "../model/plans";
import { AvatarStack, Meter } from "../shared/bits";
import { Gantt, GanttLegend, type GanttRow } from "../shared/Gantt";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { useMe, usePermissionsFor, useToday } from "../shared/usePlanner";
import { NewPlanDialog } from "./PlanForms";
import { PlanStatusBadge, PLAN_TONE } from "./status";

export function PlansPage() {
  const t = usePT();
  const q = usePlans();
  const perms = usePermissionsFor();
  // ?new=1 (from the command palette) opens the new-plan dialog, ?template= with a template chosen.
  const [search, setSearch] = useSearchParams();
  const [creating, setCreating] = useState(() => search.get("new") === "1" || search.has("template"));
  const [fromTemplate] = useState(() => search.get("template") ?? "");
  return (
    <PlannerPage
      title={t("plansTitle")}
      description={t("plansDescription")}
      actions={
        <Button variant="primary" onClick={() => setCreating(true)} disabled={!perms.can("planner.plans.create")} disabledReason={perms.reason("planner.plans.create")}>
          <Plus aria-hidden className="size-4" />
          {t("newPlan")}
        </Button>
      }
    >
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data.length === 0 ? <EmptyState headingLevel={2} icon={Compass} title={t("noPlansTitle")} description={t("noPlansBody")} /> : <Plans plans={q.data} />}
      {creating && (
        <NewPlanDialog
          initialTemplate={fromTemplate}
          onClose={() => {
            setCreating(false);
            if (search.has("new") || search.has("template")) {
              const p = new URLSearchParams(search);
              p.delete("new");
              p.delete("template");
              setSearch(p, { replace: true });
            }
          }}
        />
      )}
    </PlannerPage>
  );
}

function Plans({ plans }: { plans: Plan[] }) {
  const t = usePT();
  const me = useMe();
  const todayDay = useToday();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [params, setParams] = useSearchParams();
  const status = (PLAN_STATUSES as readonly string[]).includes(params.get("status") ?? "") ? (params.get("status") as PlanStatus) : null;
  const counts = Object.fromEntries(PLAN_STATUSES.map((s) => [s, plans.filter((p) => p.status === s).length])) as Record<PlanStatus, number>;
  const awaiting = plans.filter((p) => p.status === "proposed" && [...p.reviews].reverse().find((r) => r.action === "submit")?.by !== me);
  const shown = status ? plans.filter((p) => p.status === status) : plans.filter((p) => p.status !== "cancelled");
  const rows = useMemo(
    () =>
      [...shown].sort((a, b) => a.start.localeCompare(b.start)).map(
        (p): GanttRow => ({
          id: p.id,
          label: p.title,
          sublabel: t(`planKind_${p.kind}`),
          from: p.start,
          to: p.end,
          tone: PLAN_TONE[p.status],
          progress: planCompletion(p),
          href: `${base}/plans/${encodeURIComponent(p.id)}`,
          baseline: p.baseline_start && p.baseline_end ? { from: p.baseline_start, to: p.baseline_end } : null,
          status: t(`planStatus_${p.status}`),
        }),
      ),
    [shown, t, base],
  );
  const range = timelineRange([...rows, ...rows.flatMap((r) => (r.baseline ? [r.baseline] : []))], todayDay, 5);

  return (
    <div className="flex flex-col gap-5">
      <nav aria-label={t("planPipeline")}>
        <ol className="flex flex-wrap items-stretch gap-1.5">
          {PLAN_STATUSES.map((s, i) => (
            <li key={s} className="flex items-center gap-1.5">
              {i > 0 && i < 5 && <ChevronRight aria-hidden className="size-4 text-fg-subtle" />}
              <button
                type="button"
                aria-pressed={status === s}
                onClick={() => setParams(status === s ? {} : { status: s }, { replace: true })}
                className={clsx("flex min-w-28 flex-col items-start rounded-xl border px-3.5 py-2.5 text-start shadow-card transition-colors", status === s ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-accent/60", s === "cancelled" && "sm:ms-4")}
              >
                <span className="type-eyebrow">{t(`planStatus_${s}`)}</span>
                <span className="type-figure text-xl text-fg">{fmt.num(counts[s])}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {perms.can("planner.plans.approve") && awaiting.length > 0 && (
        <Flashbar tone="warn" title={t("awaitingReview", { count: awaiting.length })}>
          {awaiting.map((p, i) => (
            <span key={p.id}>
              {i > 0 && ", "}
              <Link to={`${base}/plans/${encodeURIComponent(p.id)}`} className="text-link hover:underline">{p.title}</Link>
            </span>
          ))}
        </Flashbar>
      )}
      {rows.length > 0 && (
        <Container title={t("portfolioTitle")} description={t("portfolioDescription")} flush>
          <div className="px-5 pt-3">
            <GanttLegend items={[{ tone: "muted", text: t("planStatus_draft") }, { tone: "warn", text: t("planStatus_proposed") }, { tone: "info", text: t("planStatus_approved") }, { tone: "accent", text: t("planStatus_in_progress") }, { tone: "ok", text: t("planStatus_done") }, { tone: "baseline", text: t("baseline") }, { tone: "today", text: t("todayShort") }]} />
          </div>
          <div className="mt-3 border-t border-line">
            <Gantt rows={rows} range={range} todayDay={todayDay} label={t("portfolioTitle")} />
          </div>
        </Container>
      )}
      <ul aria-label={t("plansList")} className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((p) => (
          <PlanCard key={p.id} plan={p} todayDay={todayDay} />
        ))}
      </ul>
      {shown.length === 0 && <EmptyState title={t("noPlansInStatus")} description={t("noPlansInStatusBody")} />}
    </div>
  );
}

function PlanCard({ plan: p, todayDay }: { plan: Plan; todayDay: string }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const h = planHealth(p, todayDay);
  const slip = slipDays(p);
  const high = p.risks.filter((r) => r.status === "open" && riskScore(r) >= 10).length;
  return (
    <li>
      <Link data-compact to={`${base}/plans/${encodeURIComponent(p.id)}`} className="flex h-full flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-accent/60">
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-fg">{p.title}</span>
            <span className="text-xs text-fg-muted">{t(`planKind_${p.kind}`)}</span>
          </span>
          <PlanStatusBadge status={p.status} />
        </span>
        <span className="flex items-center gap-2">
          <Meter value={planCompletion(p)} tone={h === "late" ? "bad" : h === "at_risk" ? "warn" : "ok"} label={t("planProgress", { done: p.progress.done, total: p.progress.tasks })} />
          <span className="shrink-0 text-xs tabular-nums text-fg-muted">{t("tasksDoneShort", { done: p.progress.done, total: p.progress.tasks })}</span>
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          <span>{t("dateRange", { from: fmt.day(p.start), to: fmt.day(p.end) })}</span>
          {slip > 0 && <span className="font-medium text-warn">{t("slip", { days: slip })}</span>}
          {slip < 0 && <span className="text-ok">{t("slipEarly", { days: -slip })}</span>}
          {h !== "none" && <span className={clsx("font-medium", h === "late" ? "text-bad" : h === "at_risk" ? "text-warn" : "text-ok")}>{t(`health_${h}`)}</span>}
          {high > 0 && <span className="font-medium text-bad">{t("highRisks", { count: high })}</span>}
          {p.progress.overdue > 0 && <span className="font-medium text-bad">{t("overdueTasks", { count: p.progress.overdue })}</span>}
        </span>
        <span className="mt-auto flex items-center justify-between gap-2">
          <AvatarStack emails={p.team.map((m) => m.email)} max={5} size="xs" />
          <span className="text-xs text-fg-subtle">{p.stations.join(", ")}</span>
        </span>
      </Link>
    </li>
  );
}

