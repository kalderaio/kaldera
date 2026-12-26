import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Activity, AudioWaveform, Download, RefreshCw } from "lucide-react";
import { useAssistantContext, useDisplayZone, useInputZone, useT } from "@openkaldera/app-sdk";
import { downloadExport, SeriesChart, useQcMinutes, useStreams, waveformExportUrl, type StreamInfo, type WaveformExportFormat } from "@openkaldera/sdk";
import { Button, ChartStack, EmptyState, ErrorState, IconButton, Input, Loading, Select, Workspace, type StackedChart } from "@openkaldera/ui";
import { BAND_POINTS, TREND_POINTS, useDerivedSeries } from "./data";
import { linkedStation } from "./deepLink";
import { rsamMessages } from "./messages";
import { Spectrogram } from "./Spectrogram";
import {
  bandEdges,
  dsarVerdict,
  fiVerdict,
  hasSpectral,
  medianOf,
  PRESETS,
  parseRange,
  rangeParams,
  rangeProblem,
  recentMedian,
  resolveRange,
  rollingMedian,
  scaleOf,
  stationStreams,
  toTrend,
  unscale,
  type RangeSel,
  type StationStreams,
  verdictText,
} from "./spectral";
import { TrendChart } from "./TrendChart";

const RAW_MS = 10 * 60_000;
/** DR is stored as integers times this (hundredths of a cm²), unless the stream's gain says otherwise. */
const DR_SCALE = 100;
const WEEK_S = 7 * 86400;
const MEDIANS = [
  { id: "off", seconds: 0 },
  { id: "1h", seconds: 3600 },
  { id: "6h", seconds: 6 * 3600 },
] as const;
type MedianId = (typeof MEDIANS)[number]["id"];

export function RsamPage() {
  const t = useT(rsamMessages);
  const streams = useStreams();
  const [chosen, setChosen] = useState(storedCharts);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const stations = useMemo(() => stationStreams(streams.data ?? []), [streams.data]);
  const range = useMemo(() => parseRange(params), [params]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const station = linkedStation(stations, params) ?? stations[0];
  const span = resolveRange(range, now);
  useAssistantContext(
    station
      ? {
          selection: { start: new Date(span.start * 1000).toISOString(), end: new Date(span.end * 1000).toISOString() },
          stations: [station.station],
        }
      : null,
  );

  if (streams.isPending) return <Loading label={t("loading")} />;
  if (streams.isError)
    return (
      <Workspace title={t("title")}>
        <ErrorState error={streams.error} onRetry={() => streams.refetch()} />
      </Workspace>
    );

  const setStation = (v: string) => {
    const next = new URLSearchParams(params);
    next.set("station", v);
    next.delete("sid");
    setParams(next, { replace: true });
  };
  const setRange = (r: RangeSel) => {
    if (r.kind === "preset") setNow(Math.floor(Date.now() / 1000));
    setParams(rangeParams(r, params), { replace: true });
  };

  if (!station)
    return (
      <Workspace title={t("title")}>
        <EmptyState title={t("noStreams")} description={t("noStreamsBody")} />
      </Workspace>
    );
  const drawn = chartsDrawn(chosen, station);
  const toggle = (c: ChartId) => {
    const next = drawn.includes(c) ? drawn.filter((x) => x !== c) : [...drawn, c];
    if (next.length === 0) return;
    setEnlarged(null);
    setChosen(next);
    storeCharts(next);
  };
  return (
    <Workspace
      title={t("title")}
      controls={
        <>
          <Select
            aria-label={t("station")}
            width="auto"
            value={station.station}
            onChange={(e) => setStation(e.target.value)}
            options={stations.map((p) => ({ value: p.station, label: `${p.network}.${p.station}` }))}
          />
          <RangePicker range={range} now={now} onChange={setRange} />
          <ChartToggles station={station} drawn={drawn} onToggle={toggle} />
        </>
      }
      actions={
        <IconButton icon={RefreshCw} label={t("refresh")} onClick={() => setNow(Math.floor(Date.now() / 1000))} disabled={range.kind === "custom"} disabledReason={t("refreshCustom")} />
      }
    >
      <StationView key={`${station.network}.${station.station}`} station={station} drawn={drawn} enlarged={enlarged} onEnlarge={setEnlarged} range={range} now={now} onRange={setRange} />
    </Workspace>
  );
}

const CHARTS = ["ssam", "rsam", "fi", "dsar", "dr", "raw"] as const;
type ChartId = (typeof CHARTS)[number];
const DEFAULT_CHARTS: ChartId[] = ["ssam", "rsam", "fi"];
const CHARTS_KEY = "kal.rsam.charts.v1";

function storedCharts(): ChartId[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CHARTS_KEY) ?? "null");
    const known = Array.isArray(v) ? CHARTS.filter((c) => v.includes(c)) : [];
    return known.length ? known : DEFAULT_CHARTS;
  } catch {
    return DEFAULT_CHARTS;
  }
}

function storeCharts(v: ChartId[]) {
  try {
    localStorage.setItem(CHARTS_KEY, JSON.stringify(v));
  } catch {
    // private mode: the choice lasts for the page only
  }
}

function hasChart(c: ChartId, s: StationStreams): boolean {
  switch (c) {
    case "ssam":
      return s.bands.some(Boolean);
    case "rsam":
      return !!s.rsam;
    case "fi":
      return !!s.fi;
    case "dsar":
      return !!s.dsar;
    case "dr":
      return !!s.drSurface || !!s.drBody;
    case "raw":
      return !!s.raw;
  }
}

/** The chosen charts this station has, in their fixed order; its first chart when it has none of them. */
function chartsDrawn(chosen: ChartId[], s: StationStreams): ChartId[] {
  const has = CHARTS.filter((c) => hasChart(c, s));
  const both = has.filter((c) => chosen.includes(c));
  return both.length ? both : has.slice(0, 1);
}

function ChartToggles({ station, drawn, onToggle }: { station: StationStreams; drawn: ChartId[]; onToggle: (c: ChartId) => void }) {
  const t = useT(rsamMessages);
  const name = `${station.network}.${station.station}`;
  const why = (c: ChartId) =>
    !hasChart(c, station)
      ? c === "dr"
        ? t("noDrBody", { station: name })
        : c === "raw"
          ? t("noRawBody")
          : t("streamMissing", { what: t(`chart_${c}`) })
      : drawn.length === 1 && drawn[0] === c
        ? t("chartLast")
        : undefined;
  return (
    <div role="group" aria-label={t("charts")} className="flex flex-wrap items-center gap-1">
      {CHARTS.map((c) => {
        const reason = why(c);
        const on = drawn.includes(c);
        return (
          <Button key={c} size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} disabled={!!reason} disabledReason={reason} onClick={() => onToggle(c)} className={clsx("px-2!", on && "border-accent! bg-accent-soft!")}>
            {t(`chart_${c}`)}
          </Button>
        );
      })}
    </div>
  );
}

const chip = (on: boolean, small = false) =>
  clsx(
    "inline-flex items-center rounded-lg border px-2 font-medium transition-colors",
    small ? "h-6 text-xs" : "h-7 text-sm",
    on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2 hover:text-fg",
  );

function RangePicker({ range, now, onChange }: { range: RangeSel; now: number; onChange: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const [custom, setCustom] = useState(range.kind === "custom");
  const zone = useDisplayZone();
  const shown = custom || range.kind === "custom";
  return (
    <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
      <div>
        <div role="group" aria-label={t("range")} className="flex flex-wrap gap-1">
          {PRESETS.map((p) => {
            const on = range.kind === "preset" && range.preset === p.id && !custom;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={on}
                className={chip(on)}
                onClick={() => {
                  setCustom(false);
                  onChange({ kind: "preset", preset: p.id });
                }}
              >
                {t(`preset_${p.id}`)}
              </button>
            );
          })}
          <button type="button" aria-pressed={shown} className={chip(shown)} onClick={() => setCustom(true)}>
            {t("presetCustom")}
          </button>
        </div>
      </div>
      {shown && <CustomRange key={`${JSON.stringify(range)} ${zone}`} range={range} now={now} onApply={onChange} />}
    </div>
  );
}

function CustomRange({ range, now, onApply }: { range: RangeSel; now: number; onApply: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const zone = useInputZone();
  const r = resolveRange(range, now);
  const [v, setV] = useState({ start: zone.show(r.start * 1000), end: zone.show(r.end * 1000) });
  const start = zone.read(v.start) / 1000;
  const end = zone.read(v.end) / 1000;
  const problem = Number.isNaN(start) || Number.isNaN(end) ? "reversed" : rangeProblem(start, end);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onApply({ kind: "custom", start, end });
      }}
    >
      <Input type="datetime-local" aria-label={t("customStart", { zone: zone.name })} title={t("customStart", { zone: zone.name })} value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} className="w-auto" invalid={!!problem} />
      <span aria-hidden>–</span>
      <Input type="datetime-local" aria-label={t("customEnd", { zone: zone.name })} title={t("customEnd", { zone: zone.name })} value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} className="w-auto" invalid={!!problem} />
      <span className="text-xs text-fg-muted">{zone.name}</span>
      <Button type="submit" size="sm" disabled={!!problem}>
        {t("applyRange")}
      </Button>
      {problem && (
        <span role="alert" className="basis-full text-xs text-bad">
          {problem === "tooLong" ? t("rangeTooLong") : t("rangeReversed")}
        </span>
      )}
    </form>
  );
}

function StationView({ station, drawn, enlarged, onEnlarge, range, now, onRange }: { station: StationStreams; drawn: ChartId[]; enlarged: string | null; onEnlarge: (id: string | null) => void; range: RangeSel; now: number; onRange: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const { start, end } = resolveRange(range, now);
  const onZoom = (r: { start: number; end: number }) => onRange({ kind: "custom", start: Math.round(r.start), end: Math.round(r.end) });
  const [medians, setMedians] = useState<{ fi: MedianId; dsar: MedianId }>({ fi: "off", dsar: "off" });
  const [wave, setWave] = useState<Wave>("surface");
  const [clock] = useState(() => Date.now());
  const raw = useMemo(() => ({ start: new Date(clock - RAW_MS), end: new Date(clock) }), [clock]);
  const name = `${station.network}.${station.station}`;
  const shared = { start, end, onZoom };
  const drStream = wave === "surface" ? station.drSurface : station.drBody;

  const chart = (id: ChartId): StackedChart => {
    switch (id) {
      case "ssam":
        return { id, title: t("spectroChart", { station: name }), weight: 1.7, minHeight: 216, fallback: 400, render: (h) => <SsamChart station={station} {...shared} height={h} /> };
      case "rsam": {
        const title = t("rsamChart", { station: name });
        return {
          id,
          title,
          actions: station.rsam && <ExportButtons sid={station.rsam.sid} what={title} start={new Date(start * 1000)} end={new Date(end * 1000)} />,
          render: (h) => <RsamTrend label={title} station={station} {...shared} height={h} />,
        };
      }
      case "fi":
      case "dsar": {
        const title = t(id === "fi" ? "fiChart" : "dsarChart", { station: name });
        return {
          id,
          title,
          actions: <MedianPicker what={title} value={medians[id]} onChange={(m) => setMedians({ ...medians, [id]: m })} />,
          render: (h) => <StreamTrend label={title} stream={station[id]} scale={scaleOf(station[id])} median={medians[id]} {...shared} height={h} />,
        };
      }
      case "dr":
        return {
          id,
          title: t("drTitle", { station: name }),
          actions: (
            <>
              <Link to="/rsam/sources" className="text-xs text-link hover:underline">
                {t("openSources")}
              </Link>
              <div role="group" aria-label={t("drWave")} className="flex gap-1">
                {WAVES.map((w) => (
                  <button key={w} type="button" aria-pressed={wave === w} className={chip(wave === w, true)} onClick={() => setWave(w)}>
                    {t(`drWave_${w}`)}
                  </button>
                ))}
              </div>
            </>
          ),
          render: (h) =>
            drStream ? (
              <StreamTrend label={t("drChart", { station: name, wave: t(`drWave_${wave}`) })} stream={drStream} scale={drStream.gain && drStream.gain > 0 ? drStream.gain : DR_SCALE} {...shared} height={h} />
            ) : (
              <p className="text-sm text-fg-muted">{t("streamMissing", { what: t(`drWave_${wave}`) })}</p>
            ),
        };
      case "raw":
        return {
          id,
          title: t("rawTitle"),
          minHeight: 240,
          fallback: 340,
          actions: station.raw && <ExportButtons sid={station.raw.sid} what={t("rawTitle")} start={raw.start} end={raw.end} />,
          // SeriesChart adds its own controls, summary and cursor around the plot.
          render: (h) => station.raw && <SeriesChart sid={station.raw.sid} start={raw.start} end={raw.end} label={t("rawChart", { station: station.station })} unit={t("counts")} height={Math.max(100, h - 140)} />,
        };
    }
  };

  return (
    <>
      {hasSpectral(station) ? (
        <Summary station={station} now={now} />
      ) : (
        <p role="status" className={clsx(strip, "text-sm text-fg-muted")}>
          <AudioWaveform aria-hidden className="size-4 shrink-0" />
          <span>
            <strong className="font-medium text-fg">{t("noSpectral")}</strong>. {t("noSpectralBody", { station: name })}
          </span>
        </p>
      )}
      <ChartStack charts={drawn.map(chart)} enlarged={enlarged} onEnlarge={onEnlarge} />
    </>
  );
}

const strip = "flex shrink-0 items-center gap-2 rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-1.5 max-lg:mb-[var(--d-gap-s)] lg:rounded-none lg:border-x-0 lg:border-t-0";
const WAVES = ["surface", "body"] as const;
type Wave = (typeof WAVES)[number];

/** Frequency Index against its 7-day median, and DSAR's change against its own: analysis, phrased neutrally. */
function Summary({ station, now }: { station: StationStreams; now: number }) {
  const t = useT(rsamMessages);
  const { items } = useDerivedSeries([station.fi, station.dsar], now - WEEK_S, now, TREND_POINTS);
  const [fi, ds] = items as [(typeof items)[number], (typeof items)[number]];
  const fiTrend = useMemo(() => toTrend(fi.columns && unscale(fi.columns, scaleOf(station.fi))), [fi.columns, station.fi]);
  const dsTrend = useMemo(() => toTrend(ds.columns && unscale(ds.columns, scaleOf(station.dsar))), [ds.columns, station.dsar]);
  const pending = fi.pending || ds.pending;
  const fiPart = fiVerdict(recentMedian(fiTrend, 3600), medianOf(fiTrend.v));
  const dsPart = dsarVerdict(recentMedian(dsTrend, 3600), medianOf(dsTrend.v));

  return (
    <div role="status" className={strip} title={t("summaryDetail")}>
      <Activity aria-hidden className="size-4 shrink-0 text-accent" />
      <p className="min-w-0 text-sm font-medium text-fg">
        {pending ? t("summaryLoading") : `${verdictText(t, fiPart)} ${verdictText(t, dsPart)}`}
        <span className="sr-only"> {t("summaryDetail")}</span>
      </p>
    </div>
  );
}

type Shared = { start: number; end: number; height: number; onZoom: (r: { start: number; end: number }) => void };

function SsamChart({ station, start, end, height, onZoom }: Shared & { station: StationStreams }) {
  const t = useT(rsamMessages);
  const bands = useMemo(() => bandEdges(station.bands), [station.bands]);
  const ssam = useDerivedSeries(station.bands, start, end, BAND_POINTS);
  const error = ssam.items.find((i) => i.error)?.error;
  if (error) return <ErrorState error={error} onRetry={ssam.refetch} />;
  if (ssam.items.some((i) => i.pending) && ssam.items.every((i) => !i.columns)) return <Loading label={t("loadingSpectra")} />;
  return <Spectrogram label={t("spectroChart", { station: `${station.network}.${station.station}` })} bands={bands} data={ssam.items} start={start} end={end} height={height} onRangeChange={onZoom} />;
}

/** RSAM, with the minutes in which its channel was clipped marked. Without quality control nothing is marked. */
function RsamTrend({ station, ...rest }: Shared & { label: string; station: StationStreams }) {
  const { start, end } = rest;
  const { data } = useQcMinutes(station.raw?.sid ?? null, new Date(start * 1000).toISOString(), new Date(end * 1000).toISOString(), true);
  const clipped = useMemo(() => (data ?? []).filter((m) => m.clipped > 0).map((m) => Date.parse(m.minute) / 1000), [data]);
  return <StreamTrend stream={station.rsam} scale={1} digits={0} clipped={clipped} {...rest} />;
}

/** One derived stream over the page's range, divided by the scale it is stored with. */
function StreamTrend({ label, stream, scale, median = "off", digits, clipped, start, end, height, onZoom }: Shared & { label: string; stream: StreamInfo | null; scale: number; median?: MedianId; digits?: number; clipped?: number[] }) {
  const t = useT(rsamMessages);
  const { items, refetch } = useDerivedSeries([stream], start, end, TREND_POINTS);
  const item = items[0]!;
  const trend = useMemo(() => toTrend(item.columns && unscale(item.columns, scale)), [item.columns, scale]);
  const win = MEDIANS.find((m) => m.id === median)!;
  const smoothed = useMemo(() => (win.seconds ? rollingMedian(trend.t, trend.v, win.seconds) : null), [trend, win.seconds]);
  if (item.error) return <ErrorState error={item.error} onRetry={refetch} />;
  if (item.pending) return <Loading label={t("loadingTrend", { what: label })} />;
  return <TrendChart label={label} trend={trend} median={smoothed} medianLabel={win.id === "off" ? undefined : t(`medianLegend_${win.id}`)} start={start} end={end} onRangeChange={onZoom} height={height} digits={digits} clipped={clipped} />;
}

function MedianPicker({ what, value, onChange }: { what: string; value: MedianId; onChange: (m: MedianId) => void }) {
  const t = useT(rsamMessages);
  return (
    <div role="group" aria-label={t("medianLabel", { what })} className="flex flex-wrap items-center gap-1">
      <span aria-hidden className="me-1 text-xs text-fg-muted">
        {t("median")}
      </span>
      {MEDIANS.map((m) => (
        <button key={m.id} type="button" aria-pressed={value === m.id} className={chip(value === m.id, true)} onClick={() => onChange(m.id)}>
          {t(`median_${m.id}`)}
        </button>
      ))}
    </div>
  );
}

/** Exports run on the server (fdsnws /v1/export); the browser only saves the file it returns. */
function ExportButtons({ sid, what, start, end }: { sid: string; what: string; start: Date; end: Date }) {
  const t = useT(rsamMessages);
  const [busy, setBusy] = useState<WaveformExportFormat | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (fmt: WaveformExportFormat) => {
    setBusy(fmt);
    setError(null);
    try {
      await downloadExport(waveformExportUrl(sid, start.toISOString(), end.toISOString(), fmt));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span role="status" className="text-xs text-fg-muted">
        {busy ? t("exporting") : ""}
      </span>
      {error != null && (
        <span role="alert" title={error instanceof Error ? error.message : undefined} className="text-xs text-bad">
          {t("exportFailed")}
        </span>
      )}
      {(["csv", "miniseed"] as const).map((fmt) => {
        const format = fmt === "csv" ? "CSV" : "miniSEED";
        return (
          <Button key={fmt} size="xs" variant="ghost" disabled={busy !== null} loading={busy === fmt} onClick={() => run(fmt)} aria-label={t("exportLabel", { what, format })}>
            {busy !== fmt && <Download aria-hidden className="size-3.5" />}
            {format}
          </Button>
        );
      })}
    </div>
  );
}
