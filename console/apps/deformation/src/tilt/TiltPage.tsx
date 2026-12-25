/**
 * Is the ground tilting away from the summit? The service's daily tilt (temperature corrected, offsets removed)
 * radial and tangential or in the instrument's axes, the tilt vector's path (hodogram), and the live raw channels
 * from the platform's data API.
 */
import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useObservations } from "@openkaldera/sdk";
import { Button, ChartStack, EmptyState, ErrorState, Loading, Select, type StackedChart } from "@openkaldera/ui";
import { useEvents, useTilt, useTiltStations } from "../api/client";
import type { TiltSeries, TiltStation } from "../api/schemas";
import { marksFor } from "../gnss/GnssPage";
import { clearSpot } from "../model/clearSpot";
import { extent, valueTicks } from "../model/ticks";
import { day, pm, plain, signed } from "../shared/format";
import { DfmWorkspace, ExportMenu, RangeControl, Segmented, useDT } from "../shared/frame";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { TimePanels, type Panel } from "../shared/TimePanels";
import { useWorkspace } from "../shared/useWorkspace";

type Axes = "radial" | "xy";
const LIVE_HOURS = 2.5;

export function TiltPage() {
  const t = useDT();
  const ws = useWorkspace();
  const st = useTiltStations();
  const events = useEvents();
  const station = st.data?.find((s) => s.station === ws.params.get("station")) ?? st.data?.[0] ?? null;
  const axes: Axes = ws.params.get("axes") === "xy" ? "xy" : "radial";
  const q = useTilt(station?.station ?? null, ws.win);
  const start = Date.parse(ws.range.from);
  const end = Date.parse(ws.range.to);

  const panels: Panel[] = useMemo(() => {
    const d = q.data;
    if (!d) return [];
    const tt = d.t.map(Date.parse);
    const line = (id: string, label: string, y: number[], color: string, unit: string, at = tt): Panel => ({ id, label, unit, series: [{ id, label, color, t: at, y, style: "line" }] });
    // A tiltmeter without a temperature sensor has no temperature panel.
    const ti = d.temperature.flatMap((v, i) => (v === null ? [] : [i]));
    const temp = ti.length ? [line("temp", t("temperature"), ti.map((i) => d.temperature[i]!), "var(--c-fg-muted)", t("unitC"), ti.map((i) => tt[i]!))] : [];
    return axes === "radial"
      ? [line("radial", t("tiltRadial"), d.radial, "var(--dfm-up)", t("unitUrad")), line("tangential", t("tiltTangential"), d.tangential, "var(--dfm-s1)", t("unitUrad")), ...temp]
      : [line("x", t("tiltX"), d.x, "var(--dfm-s1)", t("unitUrad")), line("y", t("tiltY"), d.y, "var(--dfm-s3)", t("unitUrad")), ...temp];
  }, [q.data, axes, t]);

  const exports = (
    <ExportMenu
      items={[
        { label: t("exportSeriesCsv"), disabled: !q.data, run: () => q.data && downloadCsv(`tilt-${q.data.station}.csv`, [["date", "station", "x_urad", "y_urad", "east_urad", "north_urad", "radial_urad", "tangential_urad", "temperature_c"], ...q.data.t.map((tm, i) => [tm.slice(0, 10), q.data!.station, q.data!.x[i], q.data!.y[i], q.data!.east[i], q.data!.north[i], q.data!.radial[i], q.data!.tangential[i], q.data!.temperature[i]])]) },
        { label: t("exportFigureSvg"), run: () => { const f = figure("tilt"); if (f) downloadSvg(`tilt-${station?.station}.svg`, f); } },
        { label: t("exportFigurePng"), run: () => { const f = figure("tilt"); if (f) downloadPng(`tilt-${station?.station}.png`, f); } },
        { label: t("exportHodogramSvg"), run: () => { const f = figure("hodogram"); if (f) downloadSvg(`tilt-vector-${station?.station}.svg`, f); } },
      ]}
    />
  );

  const toolbar = (
    <>
      <RangeControl />
      {st.data && st.data.length > 0 && (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-fg">{t("tiltStation")}</span>
          <Select width="auto" className="h-8" value={station?.station ?? ""} options={st.data.map((s) => ({ value: s.station, label: s.station }))} onChange={(e) => ws.set({ station: e.target.value })} />
        </label>
      )}
      <Segmented label={t("tiltAxes")} value={axes} options={[{ id: "radial", label: t("axesRadial") }, { id: "xy", label: t("axesXy") }]} onChange={(v) => ws.set({ axes: v === "radial" ? "" : v })} />
    </>
  );

  const daily: StackedChart | null = station && {
    id: "daily",
    title: t("tiltChartTitle", { station: station.station }),
    weight: 2,
    minHeight: 260,
    fallback: 480,
    footer: t("tiltChartHint", { coefficient: plain(station.temperature_coefficient, 2) }),
    render: (h) =>
      q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Loading label={t("loading")} /> : q.data.t.length === 0 ? <EmptyState title={t("noData")} description={t("noSolutionsHint")} /> : (
        <TimePanels title={t("tiltChartTitle", { station: station.station })} figureId="tilt" panels={panels} marks={marksFor(events.data, [station.station])} start={start} end={end} onZoom={ws.setSpan} digits={2} panelHeight={panelHeight(h, panels.length)} />
      ),
  };

  return (
    <DfmWorkspace title={t("navTilt")} about={{ question: t("tiltQuestion"), body: t("tiltDescription") }} actions={exports} toolbar={toolbar} busy={q.isFetching}>
      {st.isPending ? (
        <Loading label={t("loading")} />
      ) : st.isError ? (
        <ErrorState error={st.error} onRetry={() => st.refetch()} />
      ) : !station ? (
        <EmptyState title={t("noTilt")} description={t("noTiltHint")} />
      ) : (
        <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:h-full lg:flex-row lg:gap-0">
          {station.live ? <WithLive key={station.station} station={station} daily={daily!} /> : <ChartStack charts={[daily!]} enlarged={null} onEnlarge={() => undefined} />}
          <aside aria-label={t("tiltRateTitle")} className="flex shrink-0 flex-col gap-[var(--d-gap-l)] rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] lg:w-[22rem] lg:overflow-y-auto lg:rounded-none lg:border-y-0 lg:border-e-0">
            <section>
              <h2 className="text-sm font-semibold text-fg">{t("tiltRateTitle")}</h2>
              {q.data ? (
                <>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{pm(q.data.radial_rate, q.data.radial_rate_sigma, 3)}</p>
                  <p className="text-xs text-fg-muted">{t("tiltRateUnit")}</p>
                  <p className="mt-2 text-sm text-fg-muted">{q.data.radial_rate > 2 * q.data.radial_rate_sigma ? t("tiltAway") : q.data.radial_rate < -2 * q.data.radial_rate_sigma ? t("tiltTowards") : t("tiltSteady")}</p>
                </>
              ) : (
                <Loading label={t("loading")} />
              )}
            </section>
            <section>
              <h2 className="text-sm font-semibold text-fg">{t("hodogramTitle")}</h2>
              <p className="mb-2 text-xs text-fg-muted">{t("hodogramHint")}</p>
              {q.data && q.data.t.length > 1 ? <Hodogram d={q.data} station={station} /> : <Loading label={t("loading")} />}
            </section>
          </aside>
        </div>
      )}
    </DfmWorkspace>
  );
}

/** Each panel's height when `n` of them, their gaps, the time axis and the legend line share `h` pixels. */
const panelHeight = (h: number, n: number) => Math.max(56, Math.floor((h - 66 - (n - 1) * 10) / Math.max(1, n)));

/** The tilt vector's path over the window, east against north, faint at the start and solid at the end. */
function Hodogram({ d, station }: { d: TiltSeries; station: TiltStation }) {
  const t = useDT();
  const size = 300;
  const m = 34;
  const [lo, hi] = extent([...d.east, ...d.north, 0], 1, 0.12);
  const s = (v: number) => m + ((v - lo) / (hi - lo)) * (size - 2 * m);
  const sy = (v: number) => size - s(v);
  const ticks = valueTicks(lo, hi, 4);
  const n = d.east.length;
  const az = (station.radial_azimuth_deg * Math.PI) / 180;
  const cx = s(0);
  const cy = sy(0);
  // The line away from the summit stays inside the plot; its label goes near its end, where it hides the least.
  const [ux, uy] = [Math.sin(az), -Math.cos(az)];
  const room = (at: number, dir: number) => (Math.abs(dir) < 1e-6 ? Infinity : ((dir > 0 ? size - m : m) - at) / dir);
  const r = Math.min((size - 2 * m) / 2.4, room(cx, ux), room(cy, uy));
  const [tipX, tipY] = [cx + r * ux, cy + r * uy];
  const away = t("awayFromSummit");
  const line = Array.from({ length: 21 }, (_, i) => ({ x: cx + (r * ux * i) / 20, y: cy + (r * uy * i) / 20 }));
  const at = clearSpot({ x: tipX, y: tipY }, away.length * 5.4, 11, [...line, ...d.east.map((e, i) => ({ x: s(e), y: sy(d.north[i]!) }))], [m + 3, m + 3, size - m - 3, size - m - 3]);
  return (
    <figure>
      <svg data-figure="hodogram" role="img" aria-label={t("hodogramLabel", { station: station.station, from: day(d.t[0]!), to: day(d.t[n - 1]!), e: signed(d.east[n - 1]! - d.east[0]!, 2), n: signed(d.north[n - 1]! - d.north[0]!, 2) })} viewBox={`0 0 ${size} ${size}`} className="mx-auto block w-full max-w-sm font-sans">
        <rect x={m} y={m} width={size - 2 * m} height={size - 2 * m} fill="var(--c-surface)" stroke="var(--c-line)" />
        {ticks.map((v) => (
          <g key={v}>
            <line x1={s(v)} x2={s(v)} y1={m} y2={size - m} stroke="var(--c-line)" strokeDasharray={v === 0 ? undefined : "2 3"} />
            <line x1={m} x2={size - m} y1={sy(v)} y2={sy(v)} stroke="var(--c-line)" strokeDasharray={v === 0 ? undefined : "2 3"} />
            <text x={s(v)} y={size - m + 14} textAnchor="middle" fontSize={10} fill="var(--c-fg-muted)">{plain(v, 1)}</text>
            <text x={m - 4} y={sy(v) + 3} textAnchor="end" fontSize={10} fill="var(--c-fg-muted)">{plain(v, 1)}</text>
          </g>
        ))}
        <line x1={cx} y1={cy} x2={tipX} y2={tipY} stroke="var(--dfm-up)" strokeWidth={1.5} strokeDasharray="5 4" />
        {d.east.slice(1).map((e, i) => (
          <line key={i} x1={s(d.east[i]!)} y1={sy(d.north[i]!)} x2={s(e)} y2={sy(d.north[i + 1]!)} stroke="var(--dfm-s1)" strokeOpacity={0.2 + (0.8 * i) / n} strokeWidth={1.75} />
        ))}
        <circle cx={s(d.east[0]!)} cy={sy(d.north[0]!)} r={4} fill="var(--c-surface)" stroke="var(--dfm-s1)" strokeWidth={2} />
        <circle cx={s(d.east[n - 1]!)} cy={sy(d.north[n - 1]!)} r={5} fill="var(--dfm-s1)" />
        <text x={at.x} y={at.y + 9} fontSize={10} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3} paintOrder="stroke">{away}</text>
        <text x={size - m} y={size - 6} textAnchor="end" fontSize={11} fill="var(--c-fg-muted)">{t("tiltEastAxis")}</text>
        <text x={6} y={m - 10} fontSize={11} fill="var(--c-fg-muted)">{t("tiltNorthAxis")}</text>
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-x-[var(--d-gap)] text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-2.5 rounded-full border-2 border-[var(--dfm-s1)]" />{t("hodoStart", { date: day(d.t[0]!) })}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-2.5 rounded-full bg-[var(--dfm-s1)]" />{t("hodoEnd", { date: day(d.t[n - 1]!) })}</span>
      </figcaption>
    </figure>
  );
}

/** The daily chart over the last hours of the raw 1 Hz channels, straight from the platform's observations. */
function WithLive({ station, daily }: { station: TiltStation; daily: StackedChart }) {
  const t = useDT();
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [to, setTo] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const from = new Date(to - LIVE_HOURS * 3_600_000).toISOString();
  const toIso = new Date(to).toISOString();
  const x = useObservations({ station: station.station, channel: station.live!.x, from, to: toIso, limit: 10000 });
  const y = useObservations({ station: station.station, channel: station.live!.y, from, to: toIso, limit: 10000 });
  const panels: Panel[] = [x, y].map((q, i) => ({
    id: i ? "y" : "x",
    label: t(i ? "tiltY" : "tiltX"),
    unit: t("unitUrad"),
    series: [{ id: i ? "y" : "x", label: t(i ? "tiltY" : "tiltX"), color: i ? "var(--dfm-s3)" : "var(--dfm-s1)", t: (q.data?.items ?? []).map((o) => Date.parse(o.time)), y: (q.data?.items ?? []).map((o) => o.value), style: "line" as const }],
  }));
  const empty = !x.isPending && !y.isPending && !x.data?.items.length && !y.data?.items.length;
  const live: StackedChart = {
    id: "live",
    title: t("liveTitle", { station: station.station }),
    minHeight: 170,
    fallback: 280,
    actions: (
      <Button size="sm" variant="ghost" onClick={() => setTo(Math.floor(Date.now() / 60_000) * 60_000)} loading={x.isFetching || y.isFetching}>
        <RefreshCw aria-hidden className="size-4" />
        {t("refresh")}
      </Button>
    ),
    footer: t("liveHint", { hours: LIVE_HOURS, x: station.live!.x, y: station.live!.y }),
    render: (h) =>
      x.isError ? <ErrorState error={x.error} onRetry={() => x.refetch()} /> : x.isPending ? <Loading label={t("loading")} /> : empty ? <EmptyState title={t("liveNone")} description={t("liveNoneHint")} /> : (
        <TimePanels title={t("liveTitle", { station: station.station })} figureId="tilt-live" panels={panels} start={to - LIVE_HOURS * 3_600_000} end={to} digits={2} panelHeight={panelHeight(h, panels.length)} />
      ),
  };
  return <ChartStack charts={[daily, live]} enlarged={enlarged} onEnlarge={setEnlarged} />;
}
