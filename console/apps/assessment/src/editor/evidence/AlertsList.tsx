/** The activity alerts that were firing at any time in the period, with their peak against the threshold. */
import clsx from "clsx";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { formatInstant } from "@openkaldera/wavecharts";
import type { AssessmentAlert } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { formatEnergy } from "../../shared/format";

const SEV = { critical: "bg-bad", warning: "bg-warn", info: "bg-info" } as Record<string, string>;

function measureText(measure: string, v: number): string {
  return measure === "energy_j" ? formatEnergy(v) : formatNumber(v, { maximumFractionDigits: 1 });
}

export function AlertsList({ alerts, tz }: { alerts: AssessmentAlert[]; tz: string }) {
  const t = useT(assessmentMessages);
  if (!alerts.length) return <p className="text-sm text-fg-muted">{t("alertsNone")}</p>;
  return (
    <ul className="divide-y divide-line">
      {alerts.map((a) => (
        <li key={a.id} className="flex items-center gap-3 py-2 text-sm">
          <span aria-hidden className={clsx("size-2.5 shrink-0 rounded-full", SEV[a.severity] ?? "bg-fg-subtle")} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-fg">{a.display_name}</span>
            <span className="block text-xs text-fg-muted">
              {formatInstant(Date.parse(a.started_at), tz, false).slice(5, 16)}
              {" – "}
              {a.resolved_at ? formatInstant(Date.parse(a.resolved_at), tz, false).slice(5, 16) : t("alertStillFiring")}
            </span>
          </span>
          <span className="shrink-0 text-end text-xs tabular-nums text-fg-muted">
            {t("alertPeak", { peak: measureText(a.measure, a.peak ?? a.value), threshold: measureText(a.measure, a.threshold) })}
          </span>
        </li>
      ))}
    </ul>
  );
}
