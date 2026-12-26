/**
 * Seismicity: counts per type and energy, binned by the events service in the volcano's zone, or the catalogue's size
 * statistics. The charts fill the page; the totals are in the pane under them.
 */
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatNumber, useLocale, useT } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { ChartStack, EmptyState, ErrorState, Loading, SegmentedControl, Table, Td, Th, Workspace, type StackedChart } from "@openkaldera/ui";
import { readChartThemeColors } from "../shared/theme";
import { zoneLabel } from "@openkaldera/wavecharts";
import { typeInfo, useEventStream, useEventTypes, useSeismicity, useVolcanoes } from "../api";
import { FiringAlertsBanner } from "../alerts/FiringAlertsBanner";
import { EnergyChart, SmallMultiples, type BinSeries } from "./charts";
import { CatalogueSwitcher } from "../catalogues/CatalogueSwitcher";
import { volcanoesOf } from "../catalogues/current";
import { useCurrentCatalogue } from "../catalogues/useCurrentCatalogue";
import { pickerMessages } from "../messages";
import { SizeStatistics } from "./SizeStatistics";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import type { Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { formatEnergy } from "../shared/util";

const RANGES: Record<"day" | "hour", Preset[]> = {
  day: [
    { id: "7d", days: 7, label: "range7d" },
    { id: "30d", days: 30, label: "range30d" },
    { id: "90d", days: 90, label: "range90d" },
    { id: "365d", days: 365, label: "range365d" },
  ],
  hour: [
    { id: "24h", days: 1, label: "range24h" },
    { id: "72h", days: 3, label: "range72h" },
    { id: "7d", days: 7, label: "range7d" },
  ],
};

/** The longest span per bin: a month of hours, ten years of days (the events service allows 10 000 bins). */
const MAX_DAYS = { day: 3660, hour: 31 } as const;
/** The least height of one type's row of bars. */
const MIN_ROW = 26;
const DEFAULT = { day: "30d", hour: "72h" } as const;

export function SeismicityPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const current = useCurrentCatalogue();
  const catalogue = current.id;
  const covered = volcanoesOf(volcanoes.data, current.catalogue);
  const { volcano, missing } = useChosenVolcano(covered);
  const bin = params.get("bin") === "hour" ? "hour" : "day";
  const view = params.get("view") === "size" ? "size" : "activity";
  const [enlarged, setEnlarged] = useState<string | null>(null);
  // The service cuts the days and hours in the volcano's zone, so this page stays in it.
  const zone = volcano?.timezone ?? "UTC";
  const { range, setPreset, setCustom } = useDateRange({ presets: RANGES[bin], defaultId: DEFAULT[bin], maxDays: MAX_DAYS[bin], tz: zone });
  const { start, end } = range;
  const q = useSeismicity(volcano ? { volcano: volcano.id, catalogue, start, end, bin } : null);
  useEventStream(volcano?.id ?? null, undefined, catalogue);
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const tz = q.data?.timezone ?? volcano?.timezone ?? "UTC";
  const bins = useMemo(() => (q.data?.bins ?? []).map((b) => Date.parse(b)), [q.data]);
  const series: BinSeries[] = useMemo(() => {
    if (!q.data) return [];
    const order = (types.data ?? []).map((x) => x.code);
    const codes = [...q.data.types].sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
    return codes.map((code) => {
      const info = typeInfo(types.data, code, locale);
      return { key: code, label: info.name, color: info.color, values: q.data!.counts[code] ?? bins.map(() => 0) };
    });
  }, [q.data, types.data, locale, bins]);
  const colors = readChartThemeColors();

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} reason={(name) => t("notCovered", { catalogue: current.catalogue?.display_name || catalogue, volcano: name })} headingLevel={1} action={<CatalogueSwitcher current={current} />} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const binWord = bin === "day" ? t("binWordDay") : t("binWordHour");
  const totalEnergy = (q.data?.total.energy_j ?? []).reduce((a, b) => a + b, 0);
  const shown = series.filter((s) => s.values.some((v) => v > 0));

  const charts: StackedChart[] = q.data
    ? [
        {
          id: "counts",
          title: t("countsTitle"),
          weight: 1.6,
          minHeight: shown.length ? shown.length * MIN_ROW + 18 : 160,
          fallback: shown.length * 46 + 18,
          render: (h) =>
            shown.length === 0 ? (
              <EmptyState title={t("noSeismicity")} description={t("noEventsBody")} />
            ) : (
              <SmallMultiples
                bins={bins}
                series={shown}
                bin={bin}
                tz={tz}
                rowHeight={Math.min(140, Math.max(MIN_ROW, Math.floor((h - 18) / shown.length)))}
                describe={(s, total, max) => t("countsChart", { type: s.label, total, max, bin: binWord })}
                maxLabel={(max) => t("maxShort", { max })}
              />
            ),
        },
        {
          id: "energy",
          title: t("energyTitle"),
          minHeight: 150,
          fallback: 220,
          footer: (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: colors.accent }} />{t("energyLegendBars", { bin: binWord })}</span>
              <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: colors.warn }} />{t("energyLegendCumulative")}</span>
            </div>
          ),
          render: (h) => (
            <EnergyChart label={t("energyChart", { total: formatEnergy(totalEnergy) })} bins={bins} energyJ={q.data.total.energy_j} bin={bin} tz={tz} color={colors.accent} lineColor={colors.warn} unit={t("unitMJ")} height={h} />
          ),
        },
      ]
    : [];

  const totals = (
    <Table label={t("totalsTitle")}>
      <thead>
        <tr>
          <Th>{t("colType")}</Th>
          <Th align="right">{t("sum")}</Th>
          <Th align="right">{t("max")}</Th>
          <Th align="right">{t("mean")}</Th>
          <Th align="right">{t("energy")}</Th>
        </tr>
      </thead>
      <tbody>
        {series.map((s) => {
          const sum = s.values.reduce((a, b) => a + b, 0);
          const energy = (q.data!.energy_j[s.key] ?? []).reduce((a, b) => a + b, 0);
          return (
            <tr key={s.key}>
              <Td>
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
                  <span className="font-semibold">{s.key}</span>
                  <span className="text-xs text-fg-muted">{s.label}</span>
                </span>
              </Td>
              <Td align="right"><span className="tabular-nums">{formatNumber(sum)}</span></Td>
              <Td align="right"><span className="tabular-nums">{formatNumber(Math.max(0, ...s.values))}</span></Td>
              <Td align="right"><span className="tabular-nums">{t("perBinMean", { mean: formatNumber(sum / Math.max(1, bins.length), { maximumFractionDigits: 1 }), bin: binWord })}</span></Td>
              <Td align="right"><span className="tabular-nums">{formatEnergy(energy)}</span></Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );

  return (
    <Workspace
      title={t("seismicityTitle")}
      controls={
        <>
          <CatalogueSwitcher current={current} />
          <DateRangePicker bare range={range} presets={RANGES[bin]} maxDays={MAX_DAYS[bin]} tz={zone} onPreset={setPreset} onCustom={setCustom} />
          <SegmentedControl
            label={t("binLabel")}
            value={bin}
            onChange={(b) => set({ bin: b, range: DEFAULT[b], from: "", to: "" })}
            options={[
              { value: "day", label: t("binDay") },
              { value: "hour", label: t("binHour") },
            ]}
          />
          <SegmentedControl
            label={t("viewCharts")}
            value={view}
            onChange={(v) => {
              setEnlarged(null);
              set({ view: v === "size" ? "size" : "" });
            }}
            options={[
              { value: "activity", label: t("viewActivity") },
              { value: "size", label: t("sizeStatsTitle") },
            ]}
          />
          <span className="text-xs text-fg-muted">{zoneLabel(tz)}</span>
        </>
      }
      bottom={q.data ? { label: t("totalsTitle"), children: totals, defaultOpen: false, storageKey: "picker.seismicity.totals" } : undefined}
    >
      <div className="empty:hidden lg:p-2"><FiringAlertsBanner volcano={volcano.id} href="../alerts" /></div>
      {view === "size" ? (
        <SizeStatistics volcano={volcano.id} catalogue={catalogue} start={start} end={end} tz={tz} types={types.data} magnitudeOrder={volcano.magnitude?.order} enlarged={enlarged} onEnlarge={setEnlarged} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isPending ? (
        <Loading label={t("loading")} />
      ) : (
        <ChartStack charts={charts} enlarged={enlarged} onEnlarge={setEnlarged} />
      )}
    </Workspace>
  );
}
