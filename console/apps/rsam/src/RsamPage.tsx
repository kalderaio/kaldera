import { useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Activity, AudioWaveform, Download, Info, RefreshCw } from "lucide-react";
import { useAssistantContext, useT } from "@kalderaio/app-sdk";
import { downloadExport, SeriesChart, useStreams, waveformExportUrl, type StreamInfo, type WaveformExportFormat } from "@kalderaio/sdk";
import { Button, Card, CardHeader, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Select } from "@kalderaio/ui";
import { BAND_POINTS, TREND_POINTS, useDerivedSeries } from "./data";
import { fmtTime } from "./chartKit";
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
      <>
        <PageHeader title={t("title")} description={t("description")} />
        <ErrorState error={streams.error} onRetry={() => streams.refetch()} />
      </>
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

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          station && (
            <Button onClick={() => setNow(Math.floor(Date.now() / 1000))} disabled={range.kind === "custom"} disabledReason={t("refreshCustom")}>
              <RefreshCw aria-hidden className="size-4" />
              {t("refresh")}
            </Button>
          )
        }
      />
      {!station ? (
        <EmptyState title={t("noStreams")} description={t("noStreamsBody")} />
      ) : (
        <>
          <Card className="mb-[var(--d-gap-l)] p-[min(1rem,var(--d-pad))]">
            <div className="flex flex-wrap items-end gap-x-[var(--d-gap-l)] gap-y-[var(--d-gap)]">
              <div className="w-48">
                <Field label={t("station")}>
                  <Select value={station.station} onChange={(e) => setStation(e.target.value)} options={stations.map((p) => ({ value: p.station, label: `${p.network}.${p.station}` }))} />
                </Field>
              </div>
              <RangePicker range={range} now={now} onChange={setRange} />
            </div>
          </Card>
          <StationView key={`${station.network}.${station.station}`} station={station} range={range} now={now} onRange={setRange} />
        </>
      )}
    </>
  );
}

const chip = (on: boolean) =>
  clsx(
    "inline-flex h-8 items-center rounded-lg border px-2.5 text-sm font-medium transition-colors",
    on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2 hover:text-fg",
  );

/** datetime-local values in UTC, like the chart axes. */
const toInput = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16);
const fromInput = (v: string) => Date.parse(v + ":00Z") / 1000;

function RangePicker({ range, now, onChange }: { range: RangeSel; now: number; onChange: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const labelId = useId();
  const [custom, setCustom] = useState(range.kind === "custom");
  const shown = custom || range.kind === "custom";
  return (
    <div className="flex flex-wrap items-end gap-[var(--d-gap-s)]">
      <div>
        <div id={labelId} className="mb-1.5 text-xs font-medium text-fg">
          {t("range")}
        </div>
        <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-1">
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
      {shown && <CustomRange key={JSON.stringify(range)} range={range} now={now} onApply={onChange} />}
    </div>
  );
}

function CustomRange({ range, now, onApply }: { range: RangeSel; now: number; onApply: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const r = resolveRange(range, now);
  const [v, setV] = useState({ start: toInput(r.start), end: toInput(r.end) });
  const start = fromInput(v.start);
  const end = fromInput(v.end);
  const problem = Number.isNaN(start) || Number.isNaN(end) ? "reversed" : rangeProblem(start, end);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onApply({ kind: "custom", start, end });
      }}
    >
      <Field label={t("customStart")}>
        <Input type="datetime-local" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} className="w-auto" invalid={!!problem} />
      </Field>
      <Field label={t("customEnd")}>
        <Input type="datetime-local" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} className="w-auto" invalid={!!problem} />
      </Field>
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

function StationView({ station, range, now, onRange }: { station: StationStreams; range: RangeSel; now: number; onRange: (r: RangeSel) => void }) {
  const t = useT(rsamMessages);
  const { start, end } = resolveRange(range, now);
  const zoom = (r: { start: number; end: number }) => onRange({ kind: "custom", start: Math.round(r.start), end: Math.round(r.end) });
  const spectral = hasSpectral(station);

  return (
    <>
      {spectral ? <Summary station={station} now={now} /> : null}
      <Explainer />
      {spectral ? (
        <SpectralCharts station={station} start={start} end={end} onZoom={zoom} />
      ) : (
        <Card className="mb-[var(--d-gap-l)]">
          <EmptyState icon={AudioWaveform} headingLevel={2} title={t("noSpectral")} description={t("noSpectralBody", { station: `${station.network}.${station.station}` })} />
        </Card>
      )}
      {station.rsam && <RsamCharts station={station} rsam={station.rsam} start={start} end={end} onZoom={zoom} />}
    </>
  );
}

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
    <div role="status" className="mb-[var(--d-gap)] flex items-start gap-[var(--d-gap-s)] rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
      <Activity aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold text-fg">{pending ? t("summaryLoading") : `${verdictText(t, fiPart)} ${verdictText(t, dsPart)}`}</p>
        <p className="text-sm text-fg-muted">{t("summaryDetail")}</p>
      </div>
    </div>
  );
}

function Explainer() {
  const t = useT(rsamMessages);
  return (
    <details className="group mb-[var(--d-gap-l)] rounded-xl border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-[min(1rem,var(--d-pad))] py-2.5 text-sm font-medium text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <Info aria-hidden className="size-4 text-fg-muted" />
        {t("explainTitle")}
      </summary>
      <div className="grid gap-[var(--d-gap)] border-t border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm text-fg-muted md:grid-cols-3">
        {(["Ssam", "Fi", "Dsar"] as const).map((k) => (
          <div key={k}>
            <h2 className="mb-1 text-sm font-semibold text-fg">{t(`explain${k}Title`)}</h2>
            <p>{t(`explain${k}`)}</p>
          </div>
        ))}
        <p className="md:col-span-3">{t("explainReading")}</p>
      </div>
    </details>
  );
}

function SpectralCharts({ station, start, end, onZoom }: { station: StationStreams; start: number; end: number; onZoom: (r: { start: number; end: number }) => void }) {
  const t = useT(rsamMessages);
  const bands = useMemo(() => bandEdges(station.bands), [station.bands]);
  const ssam = useDerivedSeries(station.bands, start, end, BAND_POINTS);
  const ratios = useDerivedSeries([station.fi, station.dsar], start, end, TREND_POINTS);
  const name = `${station.network}.${station.station}`;
  const ssamError = ssam.items.find((i) => i.error)?.error;
  const ssamPending = ssam.items.some((i) => i.pending) && ssam.items.every((i) => !i.columns);
  const [fi, ds] = ratios.items as [(typeof ratios.items)[number], (typeof ratios.items)[number]];
  const fiTrend = useMemo(() => toTrend(fi.columns && unscale(fi.columns, scaleOf(station.fi))), [fi.columns, station.fi]);
  const dsTrend = useMemo(() => toTrend(ds.columns && unscale(ds.columns, scaleOf(station.dsar))), [ds.columns, station.dsar]);

  return (
    <>
      <Card className="mb-[var(--d-gap-l)]">
        <CardHeader title={t("spectroTitle", { station: name })} description={t("spectroDescription", { from: fmtTime(start), to: fmtTime(end) })} />
        <div className="p-[min(1rem,var(--d-pad))]">
          {ssamError ? (
            <ErrorState error={ssamError} onRetry={ssam.refetch} />
          ) : ssamPending ? (
            <Loading label={t("loadingSpectra")} />
          ) : (
            <Spectrogram label={t("spectroChart", { station: name })} bands={bands} data={ssam.items} start={start} end={end} onRangeChange={onZoom} />
          )}
        </div>
      </Card>
      <Card className="mb-[var(--d-gap-l)]">
        <CardHeader title={t("ratiosTitle")} description={t("ratiosDescription")} />
        <div className="grid gap-[var(--d-gap-l)] p-[min(1rem,var(--d-pad))]">
          {ratios.items.find((i) => i.error) ? (
            <ErrorState error={ratios.items.find((i) => i.error)!.error} onRetry={ratios.refetch} />
          ) : (
            <>
              <RatioTrend label={t("fiChart", { station: name })} stream={station.fi} trend={fiTrend} pending={fi.pending} start={start} end={end} onZoom={onZoom} />
              <RatioTrend label={t("dsarChart", { station: name })} stream={station.dsar} trend={dsTrend} pending={ds.pending} start={start} end={end} onZoom={onZoom} />
            </>
          )}
        </div>
      </Card>
    </>
  );
}

function RatioTrend({
  label,
  stream,
  trend,
  pending,
  start,
  end,
  onZoom,
}: {
  label: string;
  stream: StreamInfo | null;
  trend: ReturnType<typeof toTrend>;
  pending: boolean;
  start: number;
  end: number;
  onZoom: (r: { start: number; end: number }) => void;
}) {
  const t = useT(rsamMessages);
  const [median, setMedian] = useState<MedianId>("off");
  const win = MEDIANS.find((m) => m.id === median)!;
  const smoothed = useMemo(() => (win.seconds ? rollingMedian(trend.t, trend.v, win.seconds) : null), [trend, win.seconds]);
  if (!stream) return <p className="text-sm text-fg-muted">{t("streamMissing", { what: label })}</p>;
  if (pending) return <Loading label={t("loadingTrend", { what: label })} />;
  return (
    <div>
      <div role="group" aria-label={t("medianLabel", { what: label })} className="mb-2 flex flex-wrap items-center gap-1">
        <span aria-hidden className="me-1 text-xs text-fg-muted">
          {t("median")}
        </span>
        {MEDIANS.map((m) => (
          <button key={m.id} type="button" aria-pressed={median === m.id} className={clsx(chip(median === m.id), "h-7 text-xs")} onClick={() => setMedian(m.id)}>
            {t(`median_${m.id}`)}
          </button>
        ))}
      </div>
      <TrendChart label={label} trend={trend} median={smoothed} medianLabel={win.id === "off" ? undefined : t(`medianLegend_${win.id}`)} start={start} end={end} onRangeChange={onZoom} />
    </div>
  );
}

function RsamCharts({ station, rsam, start, end, onZoom }: { station: StationStreams; rsam: StreamInfo; start: number; end: number; onZoom: (r: { start: number; end: number }) => void }) {
  const t = useT(rsamMessages);
  const { items, refetch } = useDerivedSeries([rsam], start, end, TREND_POINTS);
  const item = items[0]!;
  const trend = useMemo(() => toTrend(item.columns), [item.columns]);
  const [now] = useState(() => Date.now());
  const rawWin = useMemo(() => ({ start: new Date(now - RAW_MS), end: new Date(now) }), [now]);
  const what = t("rsamTitle", { station: station.station });

  return (
    <>
      <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader
            title={what}
            description={t("rsamDescription", { sid: rsam.sid })}
            actions={<ExportButtons sid={rsam.sid} what={what} start={new Date(start * 1000)} end={new Date(end * 1000)} />}
          />
          <div className="p-[min(1rem,var(--d-pad))]">
            {item.error ? (
              <ErrorState error={item.error} onRetry={refetch} />
            ) : item.pending ? (
              <Loading label={t("loadingTrend", { what })} />
            ) : (
              <TrendChart label={t("rsamChart", { station: station.station })} trend={trend} median={null} start={start} end={end} onRangeChange={onZoom} digits={0} />
            )}
          </div>
        </Card>
        <DrCard station={station} start={start} end={end} onZoom={onZoom} />
      </div>

      <Card className="mt-[var(--d-gap-l)]">
        {station.raw ? (
          <>
            <CardHeader
              title={t("rawTitle")}
              description={t("rawDescription", { sid: station.raw.sid })}
              actions={<ExportButtons sid={station.raw.sid} what={t("rawTitle")} start={rawWin.start} end={rawWin.end} />}
            />
            <div className="p-[min(1rem,var(--d-pad))]">
              <SeriesChart sid={station.raw.sid} start={rawWin.start} end={rawWin.end} label={t("rawChart", { station: station.station })} unit={t("counts")} height={200} />
            </div>
          </>
        ) : (
          <EmptyState title={t("noRaw")} description={t("noRawBody")} />
        )}
      </Card>
    </>
  );
}

/** Reduced displacement from the asl service beside RSAM: the same minutes, in cm², body- or surface-wave form. */
function DrCard({ station, start, end, onZoom }: { station: StationStreams; start: number; end: number; onZoom: (r: { start: number; end: number }) => void }) {
  const t = useT(rsamMessages);
  const [wave, setWave] = useState<"surface" | "body">("surface");
  const stream = wave === "surface" ? station.drSurface : station.drBody;
  const { items, refetch } = useDerivedSeries([stream], start, end, TREND_POINTS);
  const item = items[0]!;
  const trend = useMemo(() => toTrend(item.columns && unscale(item.columns, stream?.gain && stream.gain > 0 ? stream.gain : DR_SCALE)), [item.columns, stream]);
  const what = t("drTitle", { station: station.station });

  return (
    <Card className="min-w-0">
      <CardHeader
        title={what}
        description={stream ? t("drDescription", { sid: stream.sid }) : t("drMissing")}
        actions={
          <div role="group" aria-label={t("drWave")} className="flex gap-1">
            {(["surface", "body"] as const).map((w) => (
              <button key={w} type="button" aria-pressed={wave === w} className={clsx(chip(wave === w), "h-7 text-xs")} onClick={() => setWave(w)}>
                {t(`drWave_${w}`)}
              </button>
            ))}
          </div>
        }
      />
      <div className="p-[min(1rem,var(--d-pad))]">
        {!station.drSurface && !station.drBody ? (
          <EmptyState icon={Activity} headingLevel={3} title={t("noDr")} description={t("noDrBody", { station: `${station.network}.${station.station}` })} />
        ) : !stream ? (
          <p className="text-sm text-fg-muted">{t("streamMissing", { what: t(`drWave_${wave}`) })}</p>
        ) : item.error ? (
          <ErrorState error={item.error} onRetry={refetch} />
        ) : item.pending ? (
          <Loading label={t("loadingTrend", { what })} />
        ) : (
          <TrendChart label={t("drChart", { station: station.station, wave: t(`drWave_${wave}`) })} trend={trend} median={null} start={start} end={end} onRangeChange={onZoom} digits={2} />
        )}
        <Link to="/rsam/sources" className="mt-2 inline-block text-sm text-link hover:underline">
          {t("openSources")}
        </Link>
      </div>
    </Card>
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
    <div className="flex flex-col items-end gap-2">
      <div className="flex gap-2">
        <Button size="sm" disabled={busy !== null} loading={busy === "csv"} onClick={() => run("csv")} aria-label={t("exportLabel", { what, format: "CSV" })}>
          {busy !== "csv" && <Download aria-hidden className="size-4" />}
          {t("exportCsv")}
        </Button>
        <Button size="sm" disabled={busy !== null} loading={busy === "miniseed"} onClick={() => run("miniseed")} aria-label={t("exportLabel", { what, format: "miniSEED" })}>
          {busy !== "miniseed" && <Download aria-hidden className="size-4" />}
          {t("exportMiniseed")}
        </Button>
      </div>
      <span role="status" className="text-xs text-fg-muted">
        {busy ? t("exporting") : ""}
      </span>
      {error != null && <ErrorState error={error} onRetry={() => setError(null)} />}
    </div>
  );
}
