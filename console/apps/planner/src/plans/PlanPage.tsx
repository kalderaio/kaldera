import { clsx } from "clsx";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { Check, Pencil, Trash2 } from "lucide-react";
import { useAppNavigate, useNotify } from "@kalderaio/app-sdk";
import { Button, ConfirmDialog, EmptyState, ErrorState, Loading, StatTile, Tabs } from "@kalderaio/ui";
import { useDeletePlan, usePlan } from "../api/client";
import type { Plan } from "../api/schemas";
import { PLAN_FLOW, isPlanEditable, type PlanAction } from "../model/domain";
import { PLAN_STATUS_STEPS, planCompletion, planHealth, riskScore, slipDays } from "../model/plans";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { useMe, usePeople, usePermissionsFor, useToday } from "../shared/usePlanner";
import { PlanActionDialog } from "./PlanActionDialog";
import { EditPlanDialog } from "./PlanForms";
import { ActivityFeed } from "../activity/ActivityPage";
import { Docs } from "./Docs";
import { Equipment } from "./Equipment";
import { History } from "./History";
import { Overview } from "./Overview";
import { PlanTasks } from "./PlanTasks";
import { Risks } from "./Risks";
import { PlanStatusBadge } from "./status";

const TABS = ["overview", "tasks", "docs", "risks", "equipment", "activity", "history"] as const;
type Tab = (typeof TABS)[number];

export function PlanPage() {
  const t = usePT();
  const { id = "" } = useParams();
  const q = usePlan(id);
  if (q.isPending) return <PlannerPage title={t("planTitle")}><Loading /></PlannerPage>;
  if (q.isError)
    return (
      <PlannerPage title={t("planTitle")}>
        {(q.error as { status?: number }).status === 404 ? <EmptyState headingLevel={2} title={t("planGoneTitle")} description={t("planGoneBody")} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </PlannerPage>
    );
  return <PlanDetail plan={q.data} />;
}

const ACTION_PERMISSION: Record<PlanAction, "planner.plans.update" | "planner.plans.approve"> = {
  submit: "planner.plans.update", approve: "planner.plans.approve", reject: "planner.plans.approve", start: "planner.plans.update", complete: "planner.plans.update", cancel: "planner.plans.update", reopen: "planner.plans.update",
};

function PlanDetail({ plan }: { plan: Plan }) {
  const t = usePT();
  const me = useMe();
  const todayDay = useToday();
  const perms = usePermissionsFor();
  const people = usePeople();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const del = useDeletePlan();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";
  const [action, setAction] = useState<PlanAction | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canUpdate = perms.can("planner.plans.update") && isPlanEditable(plan.status);
  const submitter = [...plan.reviews].reverse().find((r) => r.action === "submit")?.by;
  const actions = PLAN_FLOW[plan.status].filter((a) => perms.can(ACTION_PERMISSION[a]));
  const primary: PlanAction[] = ["submit", "approve", "start", "complete", "reopen"];
  const h = planHealth(plan, todayDay);
  const slip = slipDays(plan);
  const openRisks = plan.risks.filter((r) => r.status === "open");
  const high = openRisks.filter((r) => riskScore(r) >= 10).length;

  return (
    <PlannerPage
      title={plan.title}
     
      actions={
        <>
          {actions.map((a) => (
            <Button
              key={a}
              variant={a === "cancel" || a === "reject" ? "danger" : primary.includes(a) ? "primary" : "secondary"}
              onClick={() => setAction(a)}
              disabled={a === "approve" && submitter === me}
              disabledReason={a === "approve" && submitter === me ? t("approveOwn") : undefined}
            >
              {t(`planAction_${a}`)}
            </Button>
          ))}
          {canUpdate && (
            <Button onClick={() => setEditing(true)}>
              <Pencil aria-hidden className="size-4" />
              {t("edit")}
            </Button>
          )}
          {perms.can("planner.plans.update") && (plan.status === "draft" || plan.status === "cancelled") && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t("delete")}
            </Button>
          )}
        </>
      }
    >
      <div className="mb-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <PlanStatusBadge status={plan.status} />
          <span className="text-sm text-fg-muted">{t(`planKind_${plan.kind}`)}</span>
          <span className="text-sm text-fg-muted">{t("dateRange", { from: fmt.dayYear(plan.start), to: fmt.dayYear(plan.end) })}</span>
          {plan.approved_by && plan.approved_at && <span className="text-sm text-fg-muted">{t("approvedBy", { who: people.nameOf(plan.approved_by), when: fmt.dayYear(plan.approved_at) })}</span>}
        </div>
        <Stepper plan={plan} />
      </div>
      <ul aria-label={t("planKpis")} className="mb-5 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3 md:grid-cols-3 xl:grid-cols-6">
        <li><StatTile label={t("kpiProgress")} value={fmt.pct(planCompletion(plan))} hint={t("tasksDoneShort", { done: plan.progress.done, total: plan.progress.tasks })} tone={h === "late" ? "bad" : h === "at_risk" ? "warn" : "neutral"} /></li>
        <li><StatTile label={t("kpiHealth")} value={h === "none" ? "—" : t(`health_${h}`)} tone={h === "late" ? "bad" : h === "at_risk" ? "warn" : h === "on_track" ? "ok" : "neutral"} /></li>
        <li><StatTile label={t("kpiOverdue")} value={fmt.num(plan.progress.overdue)} tone={plan.progress.overdue ? "bad" : "neutral"} /></li>
        <li><StatTile label={t("kpiEffort")} value={t("hoursShort", { hours: fmt.hours(plan.progress.logged_hours) })} hint={t("ofEstimate", { hours: fmt.hours(plan.progress.estimate_hours) })} /></li>
        <li><StatTile label={t("kpiSlip")} value={!plan.baseline_end ? "—" : slip < 0 ? t("slipEarlyValue", { days: -slip }) : t("slipValue", { days: slip })} hint={plan.baseline_end ? t("baselineEnd", { date: fmt.day(plan.baseline_end) }) : t("noBaseline")} tone={slip > 0 ? "warn" : "neutral"} /></li>
        <li><StatTile label={t("kpiRisks")} value={fmt.num(openRisks.length)} hint={high ? t("highRisks", { count: high }) : undefined} tone={high ? "bad" : "neutral"} /></li>
      </ul>
      <Tabs label={t("planSections")} panelId="plan-panel" value={tab} onChange={(x) => setParams({ tab: x }, { replace: true })} tabs={TABS.map((x) => ({ id: x, label: t(`planTab_${x}`) }))} />
      <div role="tabpanel" id="plan-panel" aria-labelledby={`plan-panel-tab-${tab}`} className="pt-5">
        {tab === "overview" && <Overview plan={plan} />}
        {tab === "tasks" && <PlanTasks plan={plan} />}
        {tab === "docs" && <Docs plan={plan} />}
        {tab === "activity" && <ActivityFeed plan={plan.id} />}
        {tab === "risks" && <Risks plan={plan} canEdit={canUpdate} />}
        {tab === "equipment" && <Equipment plan={plan} canEdit={canUpdate} />}
        {tab === "history" && <History plan={plan} />}
      </div>
      {action && <PlanActionDialog plan={plan} action={action} onClose={() => setAction(null)} />}
      {editing && <EditPlanDialog plan={plan} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t("deletePlanTitle", { title: plan.title })}
        description={t("deletePlanBody", { count: plan.progress.tasks })}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(plan.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("planDeleted", { title: plan.title }) });
              navigate("plans");
            },
          })
        }
      />
    </PlannerPage>
  );
}

/** Where the plan is in its workflow; a cancelled plan shows where it stopped. */
function Stepper({ plan }: { plan: Plan }) {
  const t = usePT();
  const cancelled = plan.status === "cancelled";
  const reached = cancelled ? [...plan.reviews].reverse().find((r) => r.to === "cancelled")?.from ?? "draft" : plan.status;
  const at = PLAN_STATUS_STEPS.indexOf(reached as (typeof PLAN_STATUS_STEPS)[number]);
  return (
    <ol aria-label={t("workflow")} className="flex flex-wrap items-center gap-y-2">
      {PLAN_STATUS_STEPS.map((s, i) => {
        const done = i < at || (i === at && s === "done");
        const current = i === at && !cancelled && s !== "done";
        return (
          <li key={s} aria-current={current ? "step" : undefined} className="flex items-center">
            {i > 0 && <span aria-hidden className={clsx("mx-1.5 h-px w-6 sm:w-10", i <= at ? "bg-accent" : "bg-line")} />}
            <span className={clsx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", done ? "bg-ok-soft text-ok" : current ? "bg-accent text-accent-fg" : "bg-surface-2 text-fg-muted")}>
              {done && <Check aria-hidden className="size-3.5" />}
              {t(`planStatus_${s}`)}
            </span>
          </li>
        );
      })}
      {cancelled && (
        <li className="ms-3">
          <span className="inline-flex rounded-full bg-bad-soft px-2.5 py-1 text-xs font-medium text-bad">{t("planStatus_cancelled")}</span>
        </li>
      )}
    </ol>
  );
}
