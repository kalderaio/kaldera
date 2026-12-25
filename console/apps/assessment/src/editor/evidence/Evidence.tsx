/**
 * What the catalogue says about the period, computed by the events service and frozen at publishing.
 * Only a draft's evidence can be refreshed.
 */
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Button, Card, CardHeader } from "@openkaldera/ui";
import { formatInstant, zoneLabel } from "@openkaldera/wavecharts";
import type { EventType, Snapshot, Volcano } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { AlertsList } from "./AlertsList";
import { CountsChart, type Series } from "./CountsChart";
import { EvidenceTiles } from "./EvidenceTiles";
import { HypoPlot } from "./HypoPlot";
import { TypeComparison } from "./TypeComparison";
import { VisualObservations } from "./VisualObservations";

export function useTypeInfo(types: EventType[] | undefined) {
  const locale = useLocale();
  return (code: string) => {
    const x = types?.find((y) => y.code === code);
    return { name: x ? (locale === "id" && x.name_id ? x.name_id : x.name_en) : code, color: x?.color ?? "#8b92a8" };
  };
}

export function Evidence({ s, tz, volcano, types, canRefresh, refreshing, onRefresh, frozen, period }: { period?: { volcano: string; from: string; to: string }; s: Snapshot; tz: string; volcano: Volcano | null; types: EventType[] | undefined; canRefresh: boolean; refreshing: boolean; onRefresh: () => void; frozen: boolean }) {
  const t = useT(assessmentMessages);
  const info = useTypeInfo(types);
  const bins = s.seismicity.bins.map((b) => Date.parse(b));
  const series: Series[] = s.seismicity.types.map((code) => ({ key: code, label: info(code).name, color: info(code).color, values: s.seismicity.counts[code] ?? bins.map(() => 0) }));
  const summit = (volcano as { location?: { summit?: { lat?: number | null; lon?: number | null; elevation_m?: number | null } | null } | null } | null)?.location?.summit ?? null;
  const computed = formatInstant(Date.parse(s.computed_at), tz, false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-muted">{t(frozen ? "evidenceFrozen" : "evidenceComputed", { time: computed, zone: zoneLabel(tz) })}</p>
        {canRefresh && (
          <Button size="sm" variant="secondary" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw aria-hidden className={refreshing ? "size-4 motion-safe:animate-spin" : "size-4"} />
            {t("refreshEvidence")}
          </Button>
        )}
      </div>
      {s.seismicity.awaiting_review > 0 && (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            <strong className="font-semibold">{t("awaitingTitle", { count: s.seismicity.awaiting_review })}</strong> {t("awaitingBody")}{" "}
            <a href="/picker/events?status=preliminary&mode=automatic" className="font-medium underline underline-offset-2">{t("awaitingLink")}</a>
          </span>
        </p>
      )}
      <EvidenceTiles s={s} typeName={(c) => info(c).name} />
      <Card>
        <CardHeader title={t(s.bin === "hour" ? "countsPerHour" : "countsPerDay")} description={t("countsDescription", { zone: zoneLabel(tz) })} />
        <div className="grid gap-6 p-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <CountsChart label={t("countsChartLabel", { count: s.totals.events })} bins={bins} series={series} bin={s.bin} tz={tz} />
          <TypeComparison s={s} typeInfo={info} />
        </div>
      </Card>
      <Card>
        <CardHeader title={t("hypoTitle", { count: s.hypocentres.located })} description={t("hypoDescription")} />
        <div className="p-4">
          <HypoPlot rows={s.hypocentres.rows} summit={summit} color={(c) => info(c).color} />
        </div>
      </Card>
      {period && <VisualObservations volcano={period.volcano} from={period.from} to={period.to} />}
      <Card>
        <CardHeader title={t("alertsTitle", { count: s.alerts.length })} />
        <div className="px-4 pb-2">
          <AlertsList alerts={s.alerts} tz={tz} />
        </div>
      </Card>
    </div>
  );
}
