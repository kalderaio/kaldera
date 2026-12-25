import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQueries } from "@tanstack/react-query";
import { formatNumber, formatRelative } from "@kalderaio/app-sdk";
import { apiFetch } from "@kalderaio/sdk";
import { Container, EmptyState, ErrorState, Field, Loading, Select, useNow } from "@kalderaio/ui";
import { LAHAR_API, lk, useRainHistory, useRainSeries } from "../api/client";
import { rainSeriesSchema, type River } from "../api/schemas";
import { HOUR, idIntensity, rolling, stormCumulative } from "../model/rain";
import { TimeChart, type Threshold } from "../shared/charts";
import { LaharPage, useLT, VolcanoPicker } from "../shared/frame";
import { GaugeStateText, mm, ThresholdBar } from "../shared/ui";
import { useLaharData, type LaharData } from "../shared/useLaharData";
import { IdChart } from "./IdChart";
import { RainMatrix } from "./RainMatrix";
import { RainScene, thresholdOf, TOTALS, type Total } from "./RainScene";

const RANGES = { "6h": 6, "24h": 24, "3d": 72, "7d": 168, "30d": 720 } as const;
type Range = keyof typeof RANGES;

export function RainPage() {
  const t = useLT();
  const q = useLaharData();
  const body = q.noVolcano ? (
    <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : q.error ? (
    <ErrorState error={q.error} onRetry={q.refetch} />
  ) : q.pending || !q.data ? (
    <Loading label={t("loading")} />
  ) : q.data.rivers.length === 0 ? (
    <EmptyState title={t("noRivers")} description={t("noRiversBody")} headingLevel={2} />
  ) : (
    <RainBody d={q.data} />
  );
  return (
    <LaharPage title={t("rainTitle")} description={t("rainDescription")} actions={<VolcanoPicker />}>
      {body}
    </LaharPage>
  );
}

function RainBody({ d }: { d: LaharData }) {
  const t = useLT();
  const now = useNow(60_000);
  const [params, setParams] = useSearchParams();
  const gaugeId = params.get("gauge");
  const gauge = gaugeId ? d.gauges.find((g) => g.id === gaugeId) : undefined;
  const river: River | undefined = gauge ? undefined : (d.rivers.find((r) => r.id === params.get("river")) ?? d.rivers[0]);
  const range = (params.get("range") as Range) in RANGES ? (params.get("range") as Range) : "24h";
  const [total, setTotal] = useState<Total>("storm");
  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (k === "target") {
      p.delete("river");
      p.delete("gauge");
      const [kind, id] = (v ?? "").split(":");
      if (kind && id) p.set(kind, id);
    } else if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  const hours = RANGES[range];
  const step = hours > 72 ? 3600 : 600;
  const stepMs = step * 1000;
  const end = Math.floor(now / stepMs) * stepMs;
  const start = end - hours * HOUR;
  const fetchFrom = start - 24 * HOUR;
  const target = gauge ? { gauge: gauge.id } : river ? { river: river.id } : null;
  const series = useRainSeries(target, new Date(fetchFrom).toISOString(), new Date(end).toISOString(), step as 600 | 3600);
  const history = useRainHistory(target, 30);
  const status = gauge ? d.overview.gauges.find((g) => g.gauge_id === gauge.id) : d.overview.rivers.find((r) => r.river_id === river?.id)?.rain;
  const th = river?.thresholds;
  const name = gauge?.display_name ?? river?.display_name ?? "";

  const view = useMemo(() => {
    const s = series.data;
    if (!s) return null;
    const from = Date.parse(s.from);
    const skip = Math.max(0, Math.round((start - from) / stepMs));
    const perHour = 3600 / step;
    const tot: Record<Total, (number | null)[]> = {
      storm: stormCumulative(s.values, step),
      r1h: rolling(s.values, perHour),
      r3h: rolling(s.values, 3 * perHour),
      r24h: rolling(s.values, 24 * perHour),
    };
    return {
      from: from + skip * stepMs,
      intensity: s.values.slice(skip).map((v) => (v === null ? null : Math.round(v * perHour * 10) / 10)),
      totals: Object.fromEntries(TOTALS.map((k) => [k, tot[k].slice(skip).map((v) => (v === null ? null : Math.round(v * 10) / 10))])) as Record<Total, (number | null)[]>,
      gaps: s.gaps,
      completeness: s.completeness,
    };
  }, [series.data, start, stepMs, step]);

  const totalThresholds = (k: Total): Threshold[] => {
    if (!th) return [];
    const p = thresholdOf(th, k);
    return [
      { value: p.watch, label: t("thWatch", { v: p.watch }), tone: "warn" },
      { value: p.warning, label: t("thWarning", { v: p.warning }), tone: "bad" },
    ];
  };

  const targets = [
    ...d.rivers.map((r) => ({ value: `river:${r.id}`, label: t("targetRiver", { name: r.display_name }) })),
    ...d.gauges.map((g) => ({ value: `gauge:${g.id}`, label: t("targetGauge", { name: g.display_name }) })),
  ];
  const ongoing = history.data?.events.find((e) => e.ongoing);

  return (
    <div className="flex flex-col gap-6">
      <RainScene d={d} total={total} onTotal={setTotal} selected={gauge ? `gauge:${gauge.id}` : `river:${river?.id}`} onRiver={(id) => set("target", `river:${id}`)} onGauge={(id) => set("target", `gauge:${id}`)} />
      <div role="group" aria-label={t("viewControls")} className="flex flex-wrap items-end gap-4 rounded-xl border border-line bg-surface px-4 py-3">
        <div className="w-full sm:w-72">
          <Field label={t("rainTarget")}>
            <Select value={gauge ? `gauge:${gauge.id}` : `river:${river?.id}`} onChange={(e) => set("target", e.target.value)} options={targets} />
          </Field>
        </div>
        <div className="w-40">
          <Field label={t("range")}>
            <Select value={range} onChange={(e) => set("range", e.target.value)} options={(Object.keys(RANGES) as Range[]).map((k) => ({ value: k, label: t(`range_${k}`) }))} />
          </Field>
        </div>
        {view && (
          <p className="pb-2 text-xs text-fg-muted">
            {t("completeness", { pct: formatNumber(view.completeness * 100, { maximumFractionDigits: 0 }) })}
            {gauge && !gauge.inRegistry && ` · ${t("notInRegistry")}`}
          </p>
        )}
      </div>

      {status && (
        <section aria-label={t("rainNowLabel", { name })} className="grid gap-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <div className="type-eyebrow">{t("intensityNow")}</div>
            <div className="type-figure mt-1 text-2xl text-fg">{mm(status.intensity_mm_h)} <span className="text-sm font-normal text-fg-muted">{t("unitMmH")}</span></div>
          </div>
          {th ? (
            <>
              <ThresholdBar label={t("rain1h")} value={status.r1h} watch={th.rain_1h_mm.watch} warning={th.rain_1h_mm.warning} />
              <ThresholdBar label={t("rain3h")} value={status.r3h} watch={th.rain_3h_mm.watch} warning={th.rain_3h_mm.warning} />
              <ThresholdBar label={t("rain24h")} value={status.r24h} watch={th.rain_24h_mm.watch} warning={th.rain_24h_mm.warning} />
              <ThresholdBar label={t("stormTotal")} value={status.event_mm} watch={th.event_total_mm.watch} warning={th.event_total_mm.warning} />
            </>
          ) : (
            <>
              <Figure label={t("rain1h")} v={status.r1h} />
              <Figure label={t("rain3h")} v={status.r3h} />
              <Figure label={t("rain24h")} v={status.r24h} />
              <Figure label={t("stormTotal")} v={status.event_mm} />
            </>
          )}
        </section>
      )}

      <Container title={t("intensityTitle", { name })} description={t("intensityDescription")}>
        {series.error ? (
          <ErrorState error={series.error} onRetry={() => series.refetch()} />
        ) : !view ? (
          <Loading />
        ) : (
          <div className="flex flex-col gap-6">
            <TimeChart label={t("intensityChart")} unit="mm/h" from={view.from} stepMs={stepMs} series={[{ id: "i", label: t("intensityChart"), values: view.intensity, color: "var(--lh-rain-3)", kind: "bar" }]} gaps={view.gaps} />
            <div>
              <TimeChart label={t(`totalChart_${total}`)} unit="mm" from={view.from} stepMs={stepMs} series={[{ id: total, label: t(`total_${total}`), values: view.totals[total], color: "var(--lh-rain-4)", kind: "line" }]} thresholds={totalThresholds(total)} gaps={view.gaps} />
            </div>
          </div>
        )}
      </Container>

      <div className="grid gap-6 xl:grid-cols-2">
        <Container title={t("antecedentTitle")} description={t("antecedentDescription")}>
          {history.error ? (
            <ErrorState error={history.error} onRetry={() => history.refetch()} />
          ) : !history.data ? (
            <Loading />
          ) : (
            <TimeChart
              label={t("antecedentChart")}
              unit="mm"
              from={Date.parse(`${history.data.days[0]?.day ?? ""}T00:00:00Z`)}
              stepMs={86_400_000}
              series={[
                { id: "daily", label: t("dailyRain"), values: history.data.days.map((x) => x.mm), color: "var(--lh-rain-2)", kind: "bar" },
                { id: "eff", label: t("effectiveRain"), values: history.data.days.map((x) => x.effective_mm), color: "var(--lh-s2)", kind: "line" },
              ]}
            />
          )}
        </Container>
        <Container title={t("idSectionTitle")} description={river ? t("idDescription", { river: river.display_name }) : t("idGaugeNote")}>
          {!history.data ? (
            <Loading />
          ) : (
            <>
              <IdChart events={history.data.events} th={(river ?? d.rivers.find((r) => gauge?.river_ids.includes(r.id)) ?? d.rivers[0]!).thresholds.id_curve} />
              {ongoing && th && (
                <p className="mt-2 text-sm text-fg">
                  {t("idNow", { h: ongoing.duration_h, i: ongoing.mean_mm_h, watch: formatNumber(idIntensity(th.id_curve.watch, ongoing.duration_h), { maximumFractionDigits: 1 }), warning: formatNumber(idIntensity(th.id_curve.warning, ongoing.duration_h), { maximumFractionDigits: 1 }) })}
                </p>
              )}
            </>
          )}
        </Container>
      </div>

      <Comparison d={d} now={now} selected={gauge?.id ?? null} onPick={(id) => set("target", `gauge:${id}`)} />
    </div>
  );
}

function Figure({ label, v }: { label: string; v: number }) {
  const t = useLT();
  return (
    <div>
      <div className="type-eyebrow">{label}</div>
      <div className="type-figure mt-1 text-xl text-fg">{mm(v)} <span className="text-sm font-normal text-fg-muted">{t("unitMm")}</span></div>
    </div>
  );
}

function Comparison({ d, now, selected, onPick }: { d: LaharData; now: number; selected: string | null; onPick: (id: string) => void }) {
  const t = useLT();
  const end = Math.floor(now / HOUR) * HOUR;
  const from = end - 48 * HOUR;
  const qs = useQueries({
    queries: d.gauges.map((g) => {
      const p = { gauge: g.id, from: new Date(from).toISOString(), to: new Date(end).toISOString(), step: 3600 };
      return { queryKey: lk.rain(p), queryFn: () => apiFetch(`${LAHAR_API}/rain/series?${new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]))}`, rainSeriesSchema), staleTime: 60_000 };
    }),
  });
  const rows = d.gauges.map((g, i) => ({ id: g.id, label: g.display_name, values: qs[i]?.data?.values ?? [] }));
  const riverNames = (ids: string[]) => ids.map((id) => d.rivers.find((r) => r.id === id)?.display_name).filter(Boolean).join(", ");
  return (
    <Container title={t("compareTitle")} description={t("compareDescription")}>
      {qs.some((x) => x.isPending) ? <Loading /> : <RainMatrix rows={rows} from={from} onPick={onPick} selected={selected} />}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <caption className="sr-only">{t("compareTable")}</caption>
          <thead className="text-left text-xs text-fg-muted">
            <tr className="border-b border-line">
              <th scope="col" className="py-2 pe-3 font-medium">{t("gauge")}</th>
              <th scope="col" className="py-2 pe-3 font-medium">{t("rivers")}</th>
              <th scope="col" className="py-2 pe-3 font-medium">{t("state")}</th>
              <th scope="col" className="py-2 pe-3 text-right font-medium">{t("intensityNow")}</th>
              <th scope="col" className="py-2 pe-3 text-right font-medium">{t("rain1h")}</th>
              <th scope="col" className="py-2 pe-3 text-right font-medium">{t("rain3h")}</th>
              <th scope="col" className="py-2 pe-3 text-right font-medium">{t("rain24h")}</th>
              <th scope="col" className="py-2 pe-3 text-right font-medium">{t("antecedent7d")}</th>
              <th scope="col" className="py-2 text-right font-medium">{t("complete24h")}</th>
            </tr>
          </thead>
          <tbody>
            {d.gauges.map((g) => {
              const s = d.overview.gauges.find((x) => x.gauge_id === g.id);
              return (
                <tr key={g.id} className="border-b border-line last:border-0">
                  <td className="py-2 pe-3">
                    <button type="button" onClick={() => onPick(g.id)} className="text-start font-medium text-link hover:underline">{g.display_name}</button>
                    <div className="text-xs text-fg-muted">{g.inRegistry ? (g.site_id ? <Link to={`/network/sites/${g.site_id}`} className="hover:underline">{g.siteName ?? g.site_id}</Link> : null) : t("notInRegistry")}</div>
                  </td>
                  <td className="py-2 pe-3 text-fg-muted">{riverNames(g.river_ids) || t("unassigned")}</td>
                  <td className="py-2 pe-3">{s && <GaugeStateText state={s.state} />}{s?.last_at && s.state !== "reporting" && <div className="text-xs text-fg-muted">{formatRelative(s.last_at, now)}</div>}</td>
                  <td className="py-2 pe-3 text-right tabular-nums">{mm(s?.intensity_mm_h)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums">{mm(s?.r1h)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums">{mm(s?.r3h)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums">{mm(s?.r24h)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums">{mm(s?.antecedent_7d)}</td>
                  <td className="py-2 text-right tabular-nums">{s ? `${formatNumber(s.completeness_24h * 100, { maximumFractionDigits: 0 })}%` : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Container>
  );
}
