import clsx from "clsx";
import { CheckCircle2, Crosshair } from "lucide-react";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, IconButton, Loading, PanelSection } from "@openkaldera/ui";
import { useAlertRules, useAlerts, type Alert, type RuleStatus } from "../../../api";
import { SEVERITY_STYLE, formatMeasure, formatWindow, severityOf } from "../../../alerts/format";
import { pickerMessages } from "../../../messages";
import { localTime } from "../../../shared/util";
import type { DockContext } from "../context";
import { PANEL_TOP } from "./toolkit";

/** Firing alerts first, then every rule as a slim meter against its threshold: the activity at a glance. */
export function AlertsPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const volcano = ctx.volcano?.id ?? null;
  const firing = useAlerts(volcano, "firing");
  const rules = useAlertRules(volcano);

  if (!volcano) return <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} />;
  if (firing.isPending && rules.isPending) return <Loading label={t("dockLoading")} />;
  if (firing.isError && rules.isError) return <ErrorState error={firing.error} onRetry={() => void firing.refetch()} />;

  const list = firing.data ?? [];
  const ruleList = [...(rules.data ?? [])].sort((a, b) => b.ratio - a.ratio);
  return (
    <div className="flex flex-col">
      <div className={PANEL_TOP}>
        {list.length === 0 ? (
          <p role="status" className="flex items-center gap-2 rounded-md border border-ok/30 bg-ok-soft px-2 py-1 text-sm font-semibold text-ok">
            <CheckCircle2 aria-hidden className="size-4" />
            {t("alertsNoneFiring")}
          </p>
        ) : (
          <ul aria-label={t("alertsFiring")} className="flex flex-col gap-[var(--d-gap-s)]">
            {list.map((a) => (
              <li key={a.id}>
                <Firing alert={a} ctx={ctx} />
              </li>
            ))}
          </ul>
        )}
        <Link to="alerts" className="text-xs font-medium text-link underline-offset-2 hover:underline">
          {t("sbAlertsOpen")}
        </Link>
      </div>
      {ruleList.length > 0 && (
        <PanelSection title={t("dockActivity")} storageKey="picker.dock.alerts.rules">
          <ul className="flex flex-col gap-1">
            {ruleList.map((r) => (
              <li key={r.id}>
                <Meter rule={r} />
              </li>
            ))}
          </ul>
        </PanelSection>
      )}
    </div>
  );
}

function Firing({ alert: a, ctx }: { alert: Alert; ctx: DockContext }) {
  const t = useT(pickerMessages);
  const sev = SEVERITY_STYLE[severityOf(a.severity)];
  const started = localTime(a.started_at, ctx.timeZone);
  return (
    <div className={clsx("flex items-start gap-2 rounded-md border px-2 py-1", sev.box)}>
      <sev.Icon aria-hidden className={clsx("mt-0.5 size-4 shrink-0", sev.text)} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-fg">{a.display_name}</p>
        <p className="text-xs text-fg-muted">
          <span className={clsx("font-semibold tabular-nums", sev.text)}>{formatMeasure(a.measure, a.value)}</span>
          {" / "}
          {formatMeasure(a.measure, a.threshold)} {t("perWindow", { window: formatWindow(a.window_s) })} · {t("alertStarted", { time: started.slice(5, 16) })}
        </p>
      </div>
      <IconButton label={t("dockShowAlertStart", { name: a.display_name })} icon={Crosshair} onClick={() => ctx.jumpTo(Date.parse(a.started_at))} />
    </div>
  );
}

function Meter({ rule: r }: { rule: RuleStatus }) {
  const t = useT(pickerMessages);
  const sev = SEVERITY_STYLE[severityOf(r.severity)];
  const ratio = Number.isFinite(r.ratio) ? r.ratio : 0;
  const firing = r.state === "firing";
  const value = formatMeasure(r.measure, r.value);
  const threshold = formatMeasure(r.measure, r.threshold);
  return (
    <div>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{r.display_name}</span>
        <span className={clsx("tabular-nums", firing ? clsx("font-semibold", sev.text) : "text-fg-muted")}>
          {value} / {threshold}
        </span>
      </div>
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={r.threshold * 1.5}
        aria-valuenow={Math.min(r.value, r.threshold * 1.5)}
        aria-label={t("ruleGauge", { name: r.display_name, value, threshold, percent: Math.round(ratio * 100) })}
        className="relative mt-0.5 h-1.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={clsx("h-full rounded-full", firing ? sev.bar : ratio >= 0.7 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(1, ratio / 1.5) * 100}%` }} />
        <div aria-hidden className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: `${(1 / 1.5) * 100}%` }} />
      </div>
    </div>
  );
}
