import { formatNumber } from "@openkaldera/app-sdk";
import { useQc, useSohHistory } from "@openkaldera/sdk";
import { BatteryGlyph, Card, CardHeader, EmptyState, Loading, MassPositionBars, Sparkline } from "@openkaldera/ui";
import { useForecasts } from "../api/client";
import type { NodeState } from "../api/schemas";
import { useTT } from "../shared/condition";
import { ForecastChart, metricText } from "../shared/ForecastChart";
import { metricItems } from "../network/NodePanel";

/** Condition now (or as replayed), the trends ahead with their limits, and QC's last day of state of health. */
export function ConditionTab({ id, qcStation, state, asOf, where }: { id: string; qcStation: string; state: NodeState | undefined; asOf: boolean; where: string }) {
  const t = useTT();
  const fc = useForecasts(id);
  const qc = useQc();
  const soh = useSohHistory(asOf ? null : qcStation, 24);
  const live = qc.data?.soh.find((s) => s.station === qcStation);
  const limits = qc.data?.limits;
  const m = state?.metrics;
  const battState = state?.reasons.includes("battery-fault") ? "stopped" : state?.reasons.includes("battery-low") ? "late" : m?.battery_v === null || m?.battery_v === undefined ? "unknown" : "ok";
  const items = metricItems(t, state);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="min-w-0">
          <CardHeader title={t("condNow")} description={asOf ? t("condAsOf") : t("condLive")} />
          <div className="flex flex-col gap-3 p-4">
            <BatteryGlyph volts={m?.battery_v ?? null} state={battState} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              {items.map((x) => (
                <div key={x.label}>
                  <dt className="text-xs text-fg-muted">{x.label}</dt>
                  <dd className="text-sm font-semibold tabular-nums text-fg">{x.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("condMass")} description={t("condMassDescription")} />
          <div className="p-4">
            {!asOf && live && Object.keys(live.mass_position_pct).length > 0 ? (
              <MassPositionBars
                warnPct={limits?.mass_position_warning_pct ?? null}
                items={Object.entries(live.mass_position_pct).map(([component, pct]) => ({ component, pct, state: limits?.mass_position_warning_pct && Math.abs(pct) >= limits.mass_position_warning_pct ? "late" : "ok" }))}
              />
            ) : m?.mass_max_pct !== null && m?.mass_max_pct !== undefined ? (
              <p className="text-sm text-fg">{t("condMassMax", { v: formatNumber(m.mass_max_pct, { maximumFractionDigits: 1 }) })}</p>
            ) : (
              <p className="text-sm text-fg-muted">{t("condNoMass")}</p>
            )}
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("condLastDay")} description={t("condLastDayDescription")} />
          <div className="flex flex-col gap-3 p-4">
            {asOf ? (
              <p className="text-sm text-fg-muted">{t("condLastDayAsOf")}</p>
            ) : soh.isPending ? (
              <Loading label={t("loading")} />
            ) : (soh.data ?? []).length === 0 ? (
              <p className="text-sm text-fg-muted">{t("condNoSoh")}</p>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 text-xs text-fg-muted">{t("mBattery")}<Sparkline label={t("mBattery")} values={soh.data!.map((s) => s.battery_v)} formatValue={(v) => t("unitV", { v: formatNumber(v, { maximumFractionDigits: 2 }) })} /></div>
                <div className="flex items-center justify-between gap-3 text-xs text-fg-muted">{t("mTemperature")}<Sparkline label={t("mTemperature")} tone="muted" values={soh.data!.map((s) => s.temperature_c)} formatValue={(v) => t("unitC", { v: formatNumber(v, { maximumFractionDigits: 1 }) })} /></div>
              </>
            )}
          </div>
        </Card>
      </div>
      <Card className="min-w-0">
        <CardHeader title={t("forecastsCardTitle")} description={t("forecastsCardDescription")} />
        {fc.isPending ? (
          <Loading label={t("loading")} />
        ) : (fc.data ?? []).length === 0 ? (
          <EmptyState title={t("forecastsNone")} description={t("forecastsNoneHint")} />
        ) : (
          <div className="grid gap-4 p-4 xl:grid-cols-2">
            {fc.data!.map((f) => (
              <figure key={f.id} className="min-w-0">
                <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-fg">{metricText(t, f)}</span>
                  <span className="text-xs text-fg-muted">{t("fcSlope", { v: formatNumber(f.slope_per_day, { maximumFractionDigits: 3, signDisplay: "exceptZero" }), unit: f.unit, pct: Math.round(f.confidence * 100) })}</span>
                </figcaption>
                <ForecastChart forecast={f} where={where} height={180} />
              </figure>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
