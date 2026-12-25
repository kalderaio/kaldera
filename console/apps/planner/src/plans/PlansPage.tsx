import { clsx } from "clsx";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Compass, Plus } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, Flashbar, Loading } from "@openkaldera/ui";
import { usePlans } from "../api/client";
import type { Plan } from "../api/schemas";
import { PLAN_STATUSES, type PlanStatus } from "../model/domain";
import { awaitingReview, planCompletion, planHealth, riskScore, slipDays } from "../model/plans";
import { AvatarStack, Meter } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { StatStrip } from "../shared/StatStrip";
import { fmt, usePT } from "../shared/text";
import { useMe, usePermissionsFor, useToday } from "../shared/usePlanner";
import { NewPlanDialog } from "./PlanForms";
import { PlanTabs } from "./PlanTabs";
import { PlanStatusBadge } from "./status";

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
      toolbar={<PlanTabs />}
      actions={
        <Button size="sm" variant="primary" onClick={() => setCreating(true)} disabled={!perms.can("planner.plans.create")} disabledReason={perms.reason("planner.plans.create")}>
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

/** What is happening first, what is over last. */
const ORDER: PlanStatus[] = ["in_progress", "proposed", "approved", "draft", "done", "cancelled"];

function Plans({ plans }: { plans: Plan[] }) {
  const t = usePT();
  const me = useMe();
  const todayDay = useToday();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [params, setParams] = useSearchParams();
  const status = PLAN_STATUSES.find((s) => s === params.get("status")) ?? null;
  const awaiting = awaitingReview(plans, me);
  const shown = [...plans.filter((p) => (status ? p.status === status : p.status !== "cancelled"))].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.start.localeCompare(b.start));

  return (
    <div className="flex flex-col gap-3">
      <StatStrip
        label={t("planPipeline")}
        stats={PLAN_STATUSES.map((s) => ({
          label: t(`planStatus_${s}`),
          value: fmt.num(plans.filter((p) => p.status === s).length),
          on: status === s,
          onToggle: () => setParams(status === s ? {} : { status: s }, { replace: true }),
        }))}
      />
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
      <ul aria-label={t("plansList")} className="grid grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))] gap-3">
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
      <Link data-compact to={`${base}/plans/${encodeURIComponent(p.id)}`} className="flex h-full flex-col gap-2 rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-accent/60">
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

