/**
 * The filtered range at a glance, from the events service's aggregate (GET /v1/seismicity with the list's filters),
 * so a range of thousands of events never downloads them.
 */
import { useMemo } from "react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Card, CardHeader, StatTile, TextLink } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { typeInfo, type EventType, type Seismicity } from "../api";
import { pickerMessages } from "../messages";
import { StackedBars, type BinSeries } from "../seismicity/charts";
import { formatEnergy, formatMagnitude, localTime } from "../shared/util";
import { TypePill } from "./pills";

export function EventsSummary({ data, total, rangeText, types, tz }: { data: Seismicity; total: number | null; rangeText: string; types: EventType[] | undefined; tz: string }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const bin = data.bin === "hour" ? "hour" : "day";
  // The service cuts the days and hours in the volcano's zone.
  const cutIn = data.timezone || tz;
  const bins = useMemo(() => data.bins.map((b) => Date.parse(b)), [data]);
  const series: BinSeries[] = useMemo(
    () =>
      data.types.map((code) => {
        const info = typeInfo(types, code, locale);
        return { key: code, label: info.name, color: info.color, values: data.counts[code] ?? bins.map(() => 0) };
      }),
    [data, types, locale, bins],
  );
  const counted = data.total.counts.reduce((a, b) => a + b, 0);
  const energy = data.total.energy_j.reduce((a, b) => a + b, 0);
  const byType = series.map((s) => ({ ...s, total: s.values.reduce((a, b) => a + b, 0) })).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
  const top = Math.max(1, ...byType.map((s) => s.total));
  const big = data.largest;

  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("totalEvents")} value={total ?? counted} hint={rangeText} />
        <StatTile label={t("totalEnergy")} value={formatEnergy(energy)} />
        <StatTile
          label={t("largest")}
          value={big ? `${big.magnitude_type || "ML"} ${formatMagnitude(big.magnitude)}` : "–"}
          hint={big ? <TextLink to={big.id}>{`${big.type} · ${localTime(big.time, tz).slice(5, 16)}`}</TextLink> : undefined}
        />
        <StatTile label={t("automaticShare")} value={data.awaiting_review} tone={data.awaiting_review > 0 ? "bad" : undefined} />
      </div>

      <div className="mb-4 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title={bin === "day" ? t("perDay") : t("countsTitle")} description={t("timeZoneNote", { zone: zoneLabel(cutIn) })} />
          <div className="p-4">
            <StackedBars label={t("eventsCount", { count: counted })} bins={bins} series={series} bin={bin} tz={cutIn} />
          </div>
        </Card>
        <Card>
          <CardHeader title={t("byType")} />
          <ul className="flex flex-col gap-2 p-4 text-sm">
            {byType.length === 0 && <li className="text-fg-muted">{t("noEvents")}</li>}
            {byType.map((s) => (
              <li key={s.key} className="grid grid-cols-[4.5rem_minmax(0,1fr)_2.5rem] items-center gap-2">
                <TypePill code={s.key} color={s.color} title={s.label} />
                <span aria-hidden className="h-2.5 rounded-sm" style={{ width: `${(100 * s.total) / top}%`, minWidth: 2, backgroundColor: s.color }} />
                <span className="text-end tabular-nums text-fg-muted">{s.total}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
