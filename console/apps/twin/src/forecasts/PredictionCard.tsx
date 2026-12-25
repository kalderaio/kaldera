import { useState } from "react";
import { Link } from "react-router";
import { BatteryWarning, Cable, ChevronDown, ChevronUp, ClipboardList, Gauge, HardDrive, type LucideIcon } from "lucide-react";
import { formatDateTime, formatRelative } from "@openkaldera/app-sdk";
import { Badge, Button, buttonClass } from "@openkaldera/ui";
import { useRestorePrediction } from "../api/client";
import type { Forecast, Prediction, PredictionKind } from "../api/schemas";
import { useTT, type TT } from "../shared/condition";
import { ForecastChart } from "../shared/ForecastChart";
import { plannerTaskHref, useBase } from "../shared/links";
import { suggestedTitle } from "../shared/tasks";

const ICON: Record<PredictionKind, LucideIcon> = { battery: BatteryWarning, mass_recentre: Gauge, storage: HardDrive, link: Cable };
const TITLE_KEY = { battery: "predBattery", mass_recentre: "predMass", storage: "predStorage", link: "predLink" } as const;
export const predictionTitle = (t: TT, p: Prediction, where: string) => t(TITLE_KEY[p.kind], { where });
const STATE_KEY = { open: "stateOpen", planned: "statePlanned", dismissed: "stateDismissed", closed: "stateClosed" } as const;
export const predictionStateText = (t: TT, s: Prediction["state"]) => t(STATE_KEY[s]);

export function Confidence({ value }: { value: number }) {
  const t = useTT();
  const pct = Math.round(value * 100);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted">
      <meter min={0} max={100} low={40} high={70} optimum={100} value={pct} aria-label={t("confidence")} className="h-1.5 w-16" />
      <span className="tabular-nums">{t("confidencePct", { pct })}</span>
    </span>
  );
}

export function PredictionCard({ p, forecast, where, canPlan, canUpdate, planReason, onPlan, onDismiss, defaultOpen, linkStation = true }: { p: Prediction; forecast: Forecast | undefined; where: string; canPlan: boolean; canUpdate: boolean; planReason?: string; onPlan: () => void; onDismiss: () => void; defaultOpen?: boolean; linkStation?: boolean }) {
  const t = useTT();
  const base = useBase();
  const restore = useRestorePrediction();
  const [open, setOpen] = useState(!!defaultOpen);
  const Icon = ICON[p.kind];
  return (
    <article id={`prediction-${p.id}`} aria-label={predictionTitle(t, p, where)} className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-start gap-3">
        <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${p.severity === "fault" ? "bg-bad-soft text-bad" : "bg-warn-soft text-warn"}`}>
          <Icon aria-hidden className="size-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="type-subheading break-words text-fg">{predictionTitle(t, p, where)}</h3>
          <p className="mt-0.5 text-xs text-fg-muted">
            {t("predCrosses", { at: formatDateTime(p.crosses_at, { dateStyle: "medium" }) })} · {t("predDue", { when: formatRelative(p.due) })}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge tone={p.severity === "fault" ? "bad" : "warn"}>{p.severity === "fault" ? t("sevFault") : t("sevWarning")}</Badge>
            <Badge tone={p.state === "open" ? "info" : p.state === "planned" ? "ok" : "neutral"}>{predictionStateText(t, p.state)}</Badge>
            <Confidence value={p.confidence} />
            {linkStation && p.station && (
              <Link to={`${base}/stations/${encodeURIComponent(p.station)}`} className="text-xs text-link hover:underline">{t("predOpenStation", { station: p.station })}</Link>
            )}
          </div>
          {p.state === "dismissed" && <p className="mt-2 text-xs text-fg-muted">{t("predDismissedBy", { who: p.dismissed_by, reason: p.dismissed_reason })}</p>}
          {p.state === "planned" && p.task_id && (
            <p className="mt-2 text-xs">
              <Link to={plannerTaskHref(p.task_id)} className="inline-flex items-center gap-1 text-link hover:underline">
                <ClipboardList aria-hidden className="size-3.5" />
                {t("predTask")}
              </Link>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {p.state === "open" && (
            <>
              <Button size="sm" variant="primary" onClick={onPlan} disabled={!canPlan} disabledReason={planReason}>{t("predPlan")}</Button>
              <Button size="sm" variant="ghost" onClick={onDismiss} disabled={!canUpdate} disabledReason={planReason}>{t("dismiss")}</Button>
            </>
          )}
          {p.state === "dismissed" && (
            <Button size="sm" variant="secondary" loading={restore.isPending} disabled={!canUpdate} disabledReason={planReason} onClick={() => restore.mutate(p.id)}>{t("restore")}</Button>
          )}
        </div>
      </div>
      {forecast && (
        <div className="mt-3 border-t border-line pt-2">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={buttonClass("ghost", "sm")}>
            {open ? <ChevronUp aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
            {open ? t("predHideTrend") : t("predShowTrend")}
          </button>
          {open && (
            <div className="mt-2">
              <ForecastChart forecast={forecast} where={where} />
              <p className="mt-1 text-xs text-fg-muted">{t("predSuggested", { title: suggestedTitle(t, p, where) })}</p>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
