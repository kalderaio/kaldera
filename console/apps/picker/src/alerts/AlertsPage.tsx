/**
 * Activity alerts: what fires now, every rule as a gauge, routing and history.
 * Alerts are decision support: they never change the alert level.
 */
import clsx from "clsx";
import { Check } from "lucide-react";
import { useDisplayZone, useT } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { usePermissions, usePlatformPermissions } from "@openkaldera/sdk";
import { Card, CardHeader, EmptyState, ErrorState, Loading, PageHeader, Table, Td, Th } from "@openkaldera/ui";
import { formatInstant, zoneLabel } from "@openkaldera/wavecharts";
import { catalogueResource, MAIN, useAlertRules, useAlerts, useEventStream, useVolcanoes } from "../api";
import { pickerMessages } from "../messages";
import { Routing } from "./Routing";
import { formatDuration } from "../shared/util";
import { FiringCard } from "./FiringCard";
import { RuleGauge } from "./RuleGauge";
import { SEVERITY_STYLE, Severity, formatMeasure, severityOf } from "./format";

export function AlertsPage() {
  const t = useT(pickerMessages);
  const volcanoes = useVolcanoes();
  const { volcano, missing } = useChosenVolcano(volcanoes.data);
  const rules = useAlertRules(volcano?.id ?? null);
  const firing = useAlerts(volcano?.id ?? null, "firing");
  const history = useAlerts(volcano?.id ?? null, "resolved", 50);
  const main = usePermissions(catalogueResource(MAIN), ["events.alerts.acknowledge"]);
  const platform = usePlatformPermissions(["events.alertRouting.test"]);
  useEventStream(volcano?.id ?? null);
  const tz = useDisplayZone(volcano?.timezone);

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const order: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  const firingList = [...(firing.data ?? [])].sort((a, b) => order[severityOf(a.severity)] - order[severityOf(b.severity)]);

  return (
    <>
      <PageHeader title={t("alertsTitle")} description={t("alertsDescription")} />

      <section aria-labelledby="alerts-firing" className="mb-6">
        <h2 id="alerts-firing" className="mb-3 text-base font-semibold">{t("alertsFiring")}</h2>
        {firing.isError ? (
          <ErrorState error={firing.error} onRetry={() => firing.refetch()} />
        ) : firing.isPending ? (
          <Loading label={t("loading")} />
        ) : firingList.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-card">
            <span aria-hidden className="flex size-8 items-center justify-center rounded-full bg-ok-soft text-ok"><Check className="size-4" /></span>
            <div>
              <p className="font-semibold">{t("alertsNoneFiring")}</p>
              <p className="text-sm text-fg-muted">{t("alertsNoneFiringBody")}</p>
            </div>
          </div>
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {firingList.map((a) => (
              <li key={a.id}>
                <FiringCard alert={a} tz={tz} canAck={main.can("events.alerts.acknowledge")} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <Card className="mb-6">
        <CardHeader title={t("alertsRules")} description={t("alertsRulesDescription")} />
        <div className="p-4">
          {rules.isError ? (
            <ErrorState error={rules.error} onRetry={() => rules.refetch()} />
          ) : rules.isPending ? (
            <Loading label={t("loading")} />
          ) : (rules.data ?? []).length === 0 ? (
            <EmptyState title={t("alertsNoRules")} description={t("alertsNoRulesBody")} />
          ) : (
            <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {rules.data!.map((r) => (
                <li key={r.id}>
                  <RuleGauge rule={r} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Routing canTest={platform.can("events.alertRouting.test")} />

      <Card>
        <CardHeader title={t("alertsHistory")} description={t("timeZoneNote", { zone: zoneLabel(tz) })} />
        {history.isError ? (
          <div className="p-4"><ErrorState error={history.error} onRetry={() => history.refetch()} /></div>
        ) : history.isPending ? (
          <div className="p-4"><Loading label={t("loading")} /></div>
        ) : (history.data ?? []).length === 0 ? (
          <p className="p-4 text-sm text-fg-muted">{t("alertsHistoryEmpty")}</p>
        ) : (
          <div>
            <Table label={t("alertsHistory")}>
              <thead>
                <tr>
                  <Th>{t("colRule")}</Th>
                  <Th>{t("colStarted")}</Th>
                  <Th>{t("colLasted")}</Th>
                  <Th align="right">{t("colPeak")}</Th>
                  <Th>{t("colAcknowledged")}</Th>
                </tr>
              </thead>
              <tbody>
                {history.data!.map((a) => {
                  const sev = SEVERITY_STYLE[severityOf(a.severity)];
                  const lasted = a.resolved_at ? (Date.parse(a.resolved_at) - Date.parse(a.started_at)) / 1000 : null;
                  return (
                    <tr key={a.id}>
                      <Td>
                        <span className="inline-flex items-center gap-2">
                          <sev.Icon aria-hidden className={clsx("size-4", sev.text)} />
                          <span className="font-medium">{a.display_name}</span>
                        </span>
                      </Td>
                      <Td mono>{formatInstant(Date.parse(a.started_at), tz, false)}</Td>
                      <Td>{lasted !== null ? formatDuration(lasted) : "–"}</Td>
                      <Td align="right" mono>{formatMeasure(a.measure, a.peak)}</Td>
                      <Td className="text-xs text-fg-muted">{a.acknowledged_by || "–"}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </>
  );
}
