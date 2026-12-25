/** The catalogue's size statistics, two by two: frequency–magnitude with b and Mc, b over time, and cumulative release. */
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import clsx from "clsx";
import { formatNumber, useLocale, useT } from "@openkaldera/app-sdk";
import { ChartStack, EmptyState, ErrorState, Loading, SegmentedControl, Select, type StackedChart } from "@openkaldera/ui";
import { typeInfo, useStatistics, type EventType, type Statistics } from "../api";
import { pickerMessages } from "../messages";
import { formatEnergy, localTime } from "../shared/util";
import { readChartThemeColors } from "../shared/theme";
import { BValueChart, CumulativeChart, FmdChart, type BPoint } from "./statsCharts";
import { cumulativeLines, fmdData, magnitudeTypes } from "./statsData";

export const WINDOWS = [50, 100, 200] as const;

const f1 = (v: number) => formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f2 = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A short line under the chart: the b-value with its uncertainty above Mc, or why there is none. */
export function bSummary(s: Pick<Statistics, "b" | "b_uncertainty" | "mc" | "n_above_mc" | "magnitude_type" | "reason">, t: (k: "fmdSummary" | "fmdNoB", v: Record<string, string | number>) => string): string {
  if (s.b == null) return t("fmdNoB", { reason: s.reason || "–" });
  return t("fmdSummary", { b: f2(s.b), u: f2(s.b_uncertainty ?? 0), mc: s.mc == null ? "–" : f1(s.mc), n: formatNumber(s.n_above_mc), type: s.magnitude_type });
}

const swatch = "inline-flex items-center gap-1.5";

export function SizeStatistics({ volcano, catalogue, start, end, tz, types, magnitudeOrder, enlarged, onEnlarge }: { volcano: string; catalogue?: string; start: number; end: number; tz: string; types: EventType[] | undefined; magnitudeOrder: string[] | undefined; enlarged: string | null; onEnlarge: (id: string | null) => void }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const win = (WINDOWS as readonly number[]).includes(Number(params.get("window"))) ? Number(params.get("window")) : 100;
  const log = params.get("energy") !== "linear";
  const asked = params.get("mag") ?? "";
  const q = useStatistics({ volcano, catalogue, start, end, magnitudeType: asked || undefined, window: win });
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const colors = readChartThemeColors();
  const s = q.data;
  const fmd = useMemo(() => (s ? fmdData(s) : null), [s]);
  const order = (types ?? []).map((x) => x.code);
  const info = (code: string) => typeInfo(types, code, locale);
  const times = useMemo(() => (s?.energy.times ?? []).map((x) => Date.parse(x)), [s]);
  const bPoints: BPoint[] = useMemo(
    () =>
      (s?.b_series ?? []).map((p) => ({
        t: Date.parse(p.end),
        b: p.b,
        u: p.b_uncertainty,
        mc: p.mc,
        n: p.n,
        title: t("bPoint", { time: localTime(p.end, tz), b: f2(p.b), u: f2(p.b_uncertainty), mc: f1(p.mc), n: p.n }),
      })),
    [s, tz, t],
  );

  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) {
    const status = (q.error as { status?: number }).status;
    return status === 404 ? (
      <EmptyState title={t("statsUnavailable")} description={t("statsUnavailableBody")} />
    ) : (
      <ErrorState error={q.error} onRetry={() => q.refetch()} />
    );
  }
  const mt = s!.magnitude_type;
  const mtOptions = magnitudeTypes(magnitudeOrder, mt).map((x) => ({ value: x, label: x }));
  const energy = cumulativeLines(s!.energy.cumulative_j, info, order);
  const benioff = cumulativeLines(s!.energy.cumulative_benioff, info, order);
  const totalJ = energy.reduce((sum, l) => sum + (l.values[l.values.length - 1] ?? 0), 0);
  const bs = bPoints.length ? { min: f2(Math.min(...bPoints.map((p) => p.b))), max: f2(Math.max(...bPoints.map((p) => p.b))) } : null;

  const dashed = (color: string) => <span aria-hidden className="h-0.5 w-4 border-t-2 border-dashed" style={{ borderColor: color }} />;
  const noStrain = <EmptyState title={t("noStrain")} description={t("noEventsBody")} />;
  const typeLegend = (totals: boolean) =>
    energy.length > 0 && (
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {energy.map((l) => (
          <li key={l.key} title={l.label} className={swatch}>
            <span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: l.color }} />
            <span className="font-semibold text-fg">{l.key}</span>
            <span className="sr-only">{l.label}</span>
            {totals && formatEnergy(l.values[l.values.length - 1] ?? 0)}
          </li>
        ))}
      </ul>
    );
  const hasFmd = !!fmd && fmd.bins.length > 0;

  const charts: StackedChart[] = [
    {
      id: "fmd",
      title: t("fmdTitle"),
      minHeight: 170,
      fallback: 260,
      actions: mtOptions.length > 1 && <Select aria-label={t("magnitudeType")} width="auto" value={mt} options={mtOptions} onChange={(e) => set("mag", e.target.value)} />,
      footer: hasFmd && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className={clsx("text-sm font-medium tabular-nums", s!.b == null ? "text-fg-muted" : "text-fg")}>{bSummary(s!, t)}</p>
          <span className={swatch}><span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: colors.accent }} />{t("legendPerBin")}</span>
          <span className={swatch}><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: colors.fg }} />{t("legendAtOrAbove")}</span>
          <span className={swatch}>{dashed(colors.warn)}{t("legendFit")}</span>
        </div>
      ),
      render: (h) =>
        hasFmd ? (
          <FmdChart
            label={t("fmdChart", { count: s!.count, type: mt })}
            data={fmd}
            colors={{ bar: colors.accent, point: colors.fg, fit: colors.warn, mc: colors.warn }}
            mcLabel={fmd.mc != null ? `Mc ${f1(fmd.mc)}` : ""}
            xLabel={t("axisMagnitude", { type: mt })}
            yLabel={t("axisEvents")}
            height={h}
          />
        ) : (
          <EmptyState title={t("fmdNoData", { type: mt })} description={t("noEventsBody")} />
        ),
    },
    {
      id: "b",
      title: t("bSeriesTitle"),
      minHeight: 170,
      fallback: 220,
      actions: <SegmentedControl size="xs" label={t("windowSize")} value={String(win)} options={WINDOWS.map((n) => ({ value: String(n), label: t("windowEvents", { n }) }))} onChange={(n) => set("window", n === "100" ? "" : n)} />,
      footer: bs && bPoints.length >= 2 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span className={swatch}><span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: colors.accent }} />{t("legendB")}</span>
          <span className={swatch}><span aria-hidden className="h-2.5 w-4 rounded-sm opacity-30" style={{ backgroundColor: colors.accent }} />{t("legendBand")}</span>
          <span className={swatch}>{dashed(colors.warn)}{t("legendMcWindow")}</span>
        </div>
      ),
      render: (h) =>
        bs && bPoints.length >= 2 ? (
          <BValueChart label={t("bSeriesChart", { n: win, min: bs.min, max: bs.max })} points={bPoints} tz={tz} colors={{ line: colors.accent, band: colors.accent, mc: colors.warn }} height={h} />
        ) : (
          <EmptyState title={t("bSeriesEmpty", { n: win })} description={s!.reason || t("noEventsBody")} />
        ),
    },
    {
      id: "energy",
      title: t("cumEnergyTitle"),
      minHeight: 170,
      fallback: 220,
      actions: <SegmentedControl size="xs" label={t("energyScale")} value={log ? "log" : "linear"} options={[{ value: "log", label: t("scaleLog") }, { value: "linear", label: t("scaleLinear") }]} onChange={(v) => set("energy", v === "log" ? "" : v)} />,
      footer: typeLegend(true),
      render: (h) => (energy.length ? <CumulativeChart label={t("cumEnergyChart", { total: formatEnergy(totalJ) })} times={times} lines={energy} tz={tz} log={log} unit={t("unitJ")} height={h} /> : noStrain),
    },
    {
      id: "benioff",
      title: t("benioffTitle"),
      minHeight: 170,
      fallback: 220,
      footer: typeLegend(false),
      render: (h) => (energy.length ? <CumulativeChart label={t("benioffChart")} times={times} lines={benioff} tz={tz} log={false} unit={t("unitSqrtJ")} height={h} /> : noStrain),
    },
  ];
  return <ChartStack columns={2} charts={charts} enlarged={enlarged} onEnlarge={onEnlarge} />;
}
