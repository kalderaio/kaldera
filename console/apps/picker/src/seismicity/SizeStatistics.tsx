/** The catalogue's size statistics below the counts: frequency–magnitude with b and Mc, b over time, and cumulative release. */
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import clsx from "clsx";
import { formatNumber, useLocale, useT } from "@kalderaio/app-sdk";
import { Card, CardHeader, EmptyState, ErrorState, Field, Loading, Select } from "@kalderaio/ui";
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

function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx("h-7 rounded-md px-2.5 text-xs font-semibold", value === o.value ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SizeStatistics({ volcano, catalogue, start, end, tz, types, magnitudeOrder }: { volcano: string; catalogue?: string; start: number; end: number; tz: string; types: EventType[] | undefined; magnitudeOrder: string[] | undefined }) {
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
      <Card className="mt-4"><EmptyState title={t("statsUnavailable")} description={t("statsUnavailableBody")} /></Card>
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

  return (
    <section aria-labelledby="size-stats" className="mt-6">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 id="size-stats" className="type-subheading text-fg">{t("sizeStatsTitle")}</h2>
        {mtOptions.length > 1 && (
          <div className="w-36">
            <Field label={t("magnitudeType")}>
              <Select value={mt} options={mtOptions} onChange={(e) => set("mag", e.target.value)} />
            </Field>
          </div>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={t("fmdTitle")} description={t("fmdDescription")} />
          <div className="p-4">
            {!fmd || fmd.bins.length === 0 ? (
              <EmptyState title={t("fmdNoData", { type: mt })} description={t("noEventsBody")} />
            ) : (
              <>
                <FmdChart
                  label={t("fmdChart", { count: s!.count, type: mt })}
                  data={fmd}
                  colors={{ bar: colors.accent, point: colors.fg, fit: colors.warn, mc: colors.warn }}
                  mcLabel={fmd.mc != null ? `Mc ${f1(fmd.mc)}` : ""}
                  xLabel={t("axisMagnitude", { type: mt })}
                  yLabel={t("axisEvents")}
                />
                <div className="mt-2 flex flex-wrap gap-4 text-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: colors.accent }} />{t("legendPerBin")}</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: colors.fg }} />{t("legendAtOrAbove")}</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 border-t-2 border-dashed" style={{ borderColor: colors.warn }} />{t("legendFit")}</span>
                </div>
                <p className={clsx("mt-2 text-sm font-medium tabular-nums", s!.b == null ? "text-fg-muted" : "text-fg")}>{bSummary(s!, t)}</p>
              </>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title={t("bSeriesTitle")}
            description={t("bSeriesDescription", { n: win })}
            actions={<Segmented label={t("windowSize")} value={win} options={WINDOWS.map((n) => ({ value: n, label: t("windowEvents", { n }) }))} onChange={(n) => set("window", n === 100 ? "" : String(n))} />}
          />
          <div className="p-4">
            {bPoints.length < 2 ? (
              <EmptyState title={t("bSeriesEmpty", { n: win })} description={s!.reason || t("noEventsBody")} />
            ) : (
              <>
                <BValueChart label={t("bSeriesChart", { n: win, min: bs!.min, max: bs!.max })} points={bPoints} tz={tz} colors={{ line: colors.accent, band: colors.accent, mc: colors.warn }} />
                <div className="mt-2 flex flex-wrap gap-4 text-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: colors.accent }} />{t("legendB")}</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-4 rounded-sm opacity-30" style={{ backgroundColor: colors.accent }} />{t("legendBand")}</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 border-t-2 border-dashed" style={{ borderColor: colors.warn }} />{t("legendMcWindow")}</span>
                </div>
              </>
            )}
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader
          title={t("strainTitle")}
          description={t("strainDescription")}
          actions={<Segmented label={t("energyScale")} value={log ? "log" : "linear"} options={[{ value: "log", label: t("scaleLog") }, { value: "linear", label: t("scaleLinear") }]} onChange={(v) => set("energy", v === "log" ? "" : v)} />}
        />
        <div className="p-4">
          {energy.length === 0 ? (
            <EmptyState title={t("noStrain")} description={t("noEventsBody")} />
          ) : (
            <>
              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <h3 className="mb-1 text-sm font-semibold text-fg">{t("cumEnergyTitle")}</h3>
                  <CumulativeChart label={t("cumEnergyChart", { total: formatEnergy(totalJ) })} times={times} lines={energy} tz={tz} log={log} unit={t("unitJ")} />
                </div>
                <div>
                  <h3 className="mb-1 text-sm font-semibold text-fg">{t("benioffTitle")}</h3>
                  <CumulativeChart label={t("benioffChart")} times={times} lines={benioff} tz={tz} log={false} unit={t("unitSqrtJ")} />
                </div>
              </div>
              <ul className="mt-3 flex flex-wrap gap-4 text-xs text-fg-muted">
                {energy.map((l) => (
                  <li key={l.key} className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="h-0.5 w-4" style={{ backgroundColor: l.color }} />
                    <span className="font-semibold text-fg">{l.key}</span> {l.label} · {formatEnergy(l.values[l.values.length - 1] ?? 0)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Card>
    </section>
  );
}
