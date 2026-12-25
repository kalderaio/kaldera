import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, Card, CardHeader, EmptyState, ErrorState, Loading, Table, Td, Th } from "@openkaldera/ui";
import { useForecasts, usePlannerSchedules, usePlannerTasks, usePredictions } from "../api/client";
import type { Prediction } from "../api/schemas";
import { PredictionCard } from "../forecasts/PredictionCard";
import { CreateTaskDialog, DismissDialog } from "../forecasts/PredictionDialogs";
import { useTT } from "../shared/condition";
import { plannerScheduleHref, plannerTaskHref } from "../shared/links";

const STATE_TONE: Record<string, "bad" | "warn" | "ok" | "neutral"> = { overdue: "bad", due_soon: "warn", ok: "ok", never: "neutral" };
const STATE_KEY = { overdue: "schOverdue", due_soon: "schDueSoon", ok: "schOk", never: "schNever" } as const;

/** What the twin predicts for the station, and what the Planner has scheduled and open for it. */
export function MaintenanceTab({ id, siteId, where }: { id: string; siteId: string; where: string }) {
  const t = useTT();
  const perms = usePlatformPermissions(["twin.predictions.update", "planner.tasks.create", "planner.maintenance.list", "planner.tasks.list"]);
  const preds = usePredictions();
  const fc = useForecasts(id);
  const schedules = usePlannerSchedules(perms.can("planner.maintenance.list"));
  const tasks = usePlannerTasks(perms.can("planner.tasks.list"));
  const [planning, setPlanning] = useState<Prediction | null>(null);
  const [dismissing, setDismissing] = useState<Prediction | null>(null);
  const mine = (preds.data ?? []).filter((p) => (p.node_id === id || p.station === id) && p.state !== "dismissed");
  const mySchedules = (schedules.data ?? []).filter((s) => s.station === id || (siteId && s.site_id === siteId));
  const myTasks = (tasks.data ?? []).filter((x) => x.stations.includes(id) && x.status !== "done");
  const canUpdate = perms.can("twin.predictions.update");
  const reason = perms.reason("planner.tasks.create") ?? perms.reason("twin.predictions.update");
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t("mtPredicted")} className="flex flex-col gap-3">
        <h2 className="type-heading text-fg">{t("mtPredicted")}</h2>
        {preds.isPending ? <Loading label={t("loading")} /> : mine.length === 0 ? (
          <Card><EmptyState title={t("mtNoPredictions")} description={t("mtNoPredictionsHint")} /></Card>
        ) : (
          mine.map((p) => (
            <PredictionCard key={p.id} linkStation={false} p={p} forecast={fc.data?.find((f) => f.id === p.forecast_id)} where={where} canPlan={canUpdate && perms.can("planner.tasks.create")} canUpdate={canUpdate} planReason={reason} onPlan={() => setPlanning(p)} onDismiss={() => setDismissing(p)} />
          ))
        )}
      </section>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader title={t("mtSchedules")} description={t("mtSchedulesDescription")} />
          {!perms.can("planner.maintenance.list") ? (
            <EmptyState title={t("mtNoAccess")} description={perms.reason("planner.maintenance.list") ?? ""} />
          ) : schedules.isPending ? <Loading label={t("loading")} /> : schedules.isError ? <ErrorState error={schedules.error} onRetry={() => schedules.refetch()} /> : mySchedules.length === 0 ? (
            <EmptyState title={t("mtNoSchedules")} description={t("mtNoSchedulesHint")} />
          ) : (
            <div className="overflow-x-auto">
              <Table label={t("mtSchedules")}>
                <thead>
                  <tr>
                    <Th>{t("mtSchedule")}</Th>
                    <Th>{t("mtLastDone")}</Th>
                    <Th>{t("mtNextDue")}</Th>
                    <Th>{t("mtState")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {mySchedules.map((s) => (
                    <tr key={s.id}>
                      <Td><Link to={plannerScheduleHref(s.id)} className="text-link hover:underline">{s.title}</Link></Td>
                      <Td>{s.last_done ? formatDateTime(s.last_done, { dateStyle: "medium" }) : "—"}</Td>
                      <Td>{s.next_due ? formatDateTime(s.next_due, { dateStyle: "medium" }) : "—"}</Td>
                      <Td><Badge tone={STATE_TONE[s.state] ?? "neutral"}>{s.state in STATE_KEY ? t(STATE_KEY[s.state as keyof typeof STATE_KEY]) : s.state}</Badge></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("mtTasks")} description={t("mtTasksDescription")} />
          {!perms.can("planner.tasks.list") ? (
            <EmptyState title={t("mtNoAccess")} description={perms.reason("planner.tasks.list") ?? ""} />
          ) : tasks.isPending ? <Loading label={t("loading")} /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : myTasks.length === 0 ? (
            <EmptyState title={t("mtNoTasks")} description={t("mtNoTasksHint")} />
          ) : (
            <ul className="divide-y divide-line">
              {myTasks.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <Link to={plannerTaskHref(x.id)} className="text-sm font-medium text-link hover:underline">{x.title}</Link>
                  <span className="text-xs text-fg-muted">{x.due ? t("mtTaskDue", { at: formatDateTime(x.due, { dateStyle: "medium" }) }) : x.status}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <CreateTaskDialog prediction={planning} forecast={fc.data?.find((f) => f.id === planning?.forecast_id)} where={where} onClose={() => setPlanning(null)} />
      <DismissDialog prediction={dismissing} onClose={() => setDismissing(null)} />
    </div>
  );
}
