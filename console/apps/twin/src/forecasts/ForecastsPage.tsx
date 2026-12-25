/**
 * What will need a visit, before it fails: predicted issues on a runway of the weeks ahead, each with how sure the
 * trend is, the work it suggests as a Planner task, or a dismissal with a reason.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { CalendarClock, CheckCircle2, ClipboardList, EyeOff } from "lucide-react";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Card, CardHeader, EmptyState, ErrorState, Loading, SegmentedControl, StatTile } from "@openkaldera/ui";
import { useForecasts, useGraph, usePredictions } from "../api/client";
import type { Prediction, PredictionState } from "../api/schemas";
import { nodeLabel, useTT } from "../shared/condition";
import { TwinPage } from "../shared/TwinPage";
import { PredictionCard } from "./PredictionCard";
import { CreateTaskDialog, DismissDialog } from "./PredictionDialogs";
import { Runway } from "./Runway";

const DAY = 86_400_000;
type Filter = PredictionState | "all";

export function ForecastsPage() {
  const t = useTT();
  const [params, setParams] = useSearchParams();
  const graph = useGraph();
  const preds = usePredictions();
  const fc = useForecasts();
  const perms = usePlatformPermissions(["twin.predictions.update", "planner.tasks.create"]);
  const filter = (params.get("state") as Filter | null) ?? "open";
  const focus = params.get("prediction");
  const [planning, setPlanning] = useState<Prediction | null>(null);
  const [dismissing, setDismissing] = useState<Prediction | null>(null);

  const byId = useMemo(() => new Map((graph.data?.nodes ?? []).map((n) => [n.id, n])), [graph.data]);
  const whereOf = (p: Prediction) => nodeLabel(t, byId.get(p.node_id), p.node_id);
  const all = preds.data ?? [];
  const count = (s: PredictionState) => all.filter((p) => p.state === s).length;
  const shown = filter === "all" ? all : all.filter((p) => p.state === filter);
  const soon = all.filter((p) => p.state === "open" && Date.parse(p.due) - Date.now() <= 7 * DAY).length;
  const canUpdate = perms.can("twin.predictions.update");
  const canPlan = canUpdate && perms.can("planner.tasks.create");
  const reason = perms.reason("planner.tasks.create") ?? perms.reason("twin.predictions.update");

  useEffect(() => {
    if (!focus || !preds.data) return;
    const p = preds.data.find((x) => x.id === focus);
    if (p && filter !== "all" && p.state !== filter) setParams((q) => { const n = new URLSearchParams(q); n.set("state", "all"); return n; }, { replace: true });
    document.getElementById(`prediction-${focus}`)?.scrollIntoView?.({ block: "center" });
  }, [focus, preds.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFilter = (f: Filter) => setParams((q) => { const n = new URLSearchParams(q); if (f === "open") n.delete("state"); else n.set("state", f); return n; }, { replace: true });

  return (
    <TwinPage title={t("forecastsTitle")} description={t("forecastsDescription")}>
      {preds.isPending || graph.isPending ? (
        <Loading label={t("loading")} />
      ) : preds.isError ? (
        <ErrorState error={preds.error} onRetry={() => preds.refetch()} />
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("tileOpen")} icon={CalendarClock} tone={count("open") ? "warn" : "neutral"} value={count("open")} hint={t("tileOpenHint")} />
            <StatTile label={t("tileSoon")} icon={CalendarClock} tone={soon ? "bad" : "neutral"} value={soon} hint={t("tileSoonHint")} />
            <StatTile label={t("tilePlanned")} icon={ClipboardList} tone="ok" value={count("planned")} hint={t("tilePlannedHint")} />
            <StatTile label={t("tileDismissed")} icon={EyeOff} value={count("dismissed")} hint={t("tileDismissedHint")} />
          </div>
          <Card className="mb-5">
            <CardHeader title={t("runwayTitle")} description={t("runwayDescription")} />
            <div className="p-4">
              {all.filter((p) => p.state !== "dismissed").length === 0 ? (
                <EmptyState title={t("predNone")} description={fc.data ? t("predNoneForecasts", { count: fc.data.length }) : t("predNoneHint")} />
              ) : (
                <Runway predictions={all.filter((p) => p.state !== "dismissed")} whereOf={whereOf} onPick={(p) => setParams((q) => { const n = new URLSearchParams(q); n.set("prediction", p.id); n.set("state", "all"); return n; }, { replace: true })} />
              )}
            </div>
          </Card>
          {all.length > 0 && (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                  label={t("predFilter")}
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "open", label: t("stateOpen"), count: count("open") },
                    { value: "planned", label: t("statePlanned"), count: count("planned") },
                    { value: "dismissed", label: t("stateDismissed"), count: count("dismissed") },
                    { value: "all", label: t("filterAll"), count: all.length },
                  ]}
                />
              </div>
              {shown.length === 0 ? (
                <EmptyState icon={CheckCircle2} title={t("predNoneInState")} description={t("predNoneInStateHint")} />
              ) : (
                <div className="flex flex-col gap-3">
                  {shown.map((p) => (
                    <PredictionCard key={p.id} p={p} forecast={fc.data?.find((f) => f.id === p.forecast_id)} where={whereOf(p)} canPlan={canPlan} canUpdate={canUpdate} planReason={reason} defaultOpen={focus === p.id} onPlan={() => setPlanning(p)} onDismiss={() => setDismissing(p)} />
                  ))}
                </div>
              )}
            </>
          )}
          <CreateTaskDialog prediction={planning} forecast={fc.data?.find((f) => f.id === planning?.forecast_id)} where={planning ? whereOf(planning) : ""} onClose={() => setPlanning(null)} />
          <DismissDialog prediction={dismissing} onClose={() => setDismissing(null)} />
        </>
      )}
    </TwinPage>
  );
}
