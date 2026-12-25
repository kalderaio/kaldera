/** The chart fills the page; raw samples are under it on demand, a page at a time (the full range is the server's CSV export). */
import { useMemo, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { useSearchParams } from "react-router";
import { RefreshCw, Download } from "lucide-react";
import { downloadExport, observationsExportUrl, useObservations, useStationStatus } from "@openkaldera/sdk";
import { Button, EmptyState, ErrorState, FillHeight, Select, TimeSeriesChart, Workspace } from "@openkaldera/ui";
import { dataMessages } from "../messages";
import { SamplesTable } from "./SamplesTable";
import { summarise, toSeries } from "./series";
import { SummaryStrip } from "./SummaryStrip";

const RANGES = [
  { value: "15m", label: "range15m", ms: 15 * 60_000 },
  { value: "1h", label: "range1h", ms: 60 * 60_000 },
  { value: "6h", label: "range6h", ms: 6 * 60 * 60_000 },
  { value: "24h", label: "range24h", ms: 24 * 60 * 60_000 },
] as const;

type RangeValue = (typeof RANGES)[number]["value"];
/** The server's largest page: an hour of a 2 Hz channel fits, so a short range is not cut short. */
const MAX_POINTS = 10_000;

/** What the time-series chart draws around its plot: caption, summary, cursor row and help. */
const CHART_EXTRAS = 144;

/** The query window. It is fixed when the user asks for data, so the cache key stays stable. */
function windowFor(range: RangeValue): { from: string; to: string } {
  const to = new Date();
  const span = RANGES.find((r) => r.value === range)?.ms ?? RANGES[1].ms;
  return { from: new Date(to.getTime() - span).toISOString(), to: to.toISOString() };
}

export function DataExplorer() {
  const t = useT(dataMessages);
  const [params, setParams] = useSearchParams();
  const status = useStationStatus();
  const stations = status.data?.stations ?? [];

  const station = params.get("station") ?? stations[0]?.station_id ?? "";
  const stationRow = stations.find((s) => s.station_id === station);
  const channels = stationRow?.channels ?? [];
  const channel = params.get("channel") && channels.some((c) => c.id === params.get("channel"))
    ? (params.get("channel") as string)
    : (channels[0]?.id ?? "");
  const range = (RANGES.find((r) => r.value === params.get("range"))?.value ?? "1h") as RangeValue;

  const [win, setWin] = useState(() => windowFor(range));
  const [queried, setQueried] = useState(0);

  const query = useMemo(
    () => (station && channel ? { station, channel, from: win.from, to: win.to, limit: MAX_POINTS } : null),
    [station, channel, win],
  );
  const obs = useObservations(query);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    if (key === "station") next.delete("channel");
    setParams(next, { replace: true });
    // Changing the range or station queries fresh data straight away.
    if (key === "range") setWin(windowFor(value as RangeValue));
  };

  const refresh = () => {
    setWin(windowFor(range));
    setQueried((n) => n + 1);
  };

  const rows = obs.data?.items ?? [];
  const series = useMemo(() => toSeries(rows), [rows]);
  const summary = useMemo(() => summarise(rows, series), [rows, series]);
  const unit = channels.find((c) => c.id === channel)?.unit ?? "";
  const chartRange = useMemo(() => ({ start: Date.parse(win.from) / 1000, end: Date.parse(win.to) / 1000 }), [win]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const exportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadExport(observationsExportUrl(station, channel, win.from, win.to));
    } catch (e) {
      setExportError(e);
    } finally {
      setExporting(false);
    }
  };

  return (
    <Workspace
      title={t("dataExplorer")}
      controls={
        <>
          <Select
            aria-label={t("station")}
            width="auto"
            value={station}
            onChange={(e) => setParam("station", e.target.value)}
            disabled={stations.length === 0}
            options={stations.length === 0 ? [{ value: "", label: t("noStations") }] : stations.map((s) => ({ value: s.station_id, label: s.station_id }))}
          />
          <Select
            aria-label={t("channel")}
            width="auto"
            value={channel}
            onChange={(e) => setParam("channel", e.target.value)}
            disabled={channels.length === 0}
            options={channels.map((c) => ({ value: c.id, label: `${c.id} (${c.unit})` }))}
          />
          <Select aria-label={t("timeRange")} width="auto" value={range} onChange={(e) => setParam("range", e.target.value)} options={RANGES.map((r) => ({ value: r.value, label: t(r.label) }))} />
        </>
      }
      actions={
        <>
          <Button size="sm" onClick={exportCsv} disabled={!station || !channel || exporting}>
            <Download aria-hidden className="size-4" />
            {t("exportCsv")}
          </Button>
          <Button size="sm" variant="primary" onClick={refresh} disabled={!station || !channel}>
            <RefreshCw aria-hidden className="size-4" />
            {t("query")}
          </Button>
        </>
      }
      bottom={
        rows.length > 0
          ? {
              label: t("samplesRows", { count: rows.length }),
              children: <SamplesTable key={`${station}|${channel}|${win.from}|${win.to}`} rows={rows} />,
              defaultOpen: false,
              storageKey: "data.samples",
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-[var(--d-gap-s)] empty:hidden lg:p-[min(1rem,var(--d-pad))]">
        {status.isError && <ErrorState error={status.error} onRetry={() => status.refetch()} />}
        {!query && !status.isPending && !status.isError && <EmptyState title={t("chooseAStationAnd")} description={t("pickAStationAnd")} />}
        {exportError != null && <ErrorState error={exportError} onRetry={exportCsv} />}
        {query && obs.isError && <ErrorState error={obs.error} onRetry={refresh} />}
      </div>

      {query && (
        <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface py-[min(0.75rem,var(--d-pad))] lg:min-h-0 lg:flex-1 lg:rounded-none lg:border-0">
          <div className="px-[min(1rem,var(--d-pad))] empty:hidden">
            <SummaryStrip summary={summary} unit={unit} count={obs.data?.count ?? 0} capped={(obs.data?.count ?? 0) >= MAX_POINTS} />
          </div>
          <FillHeight min={320} fallback={280 + CHART_EXTRAS} className="px-[min(1rem,var(--d-pad))]">
            {(h) =>
              obs.isPending && queried > 0 ? (
                <div className="h-60 animate-pulse rounded-md bg-surface-2" aria-label={t("loadingSamples")} />
              ) : (
                <TimeSeriesChart
                  data={series}
                  range={chartRange}
                  onRangeChange={(r) => setWin({ from: new Date(r.start * 1000).toISOString(), to: new Date(r.end * 1000).toISOString() })}
                  unit={unit}
                  label={t("at", { channel, station })}
                  loading={obs.isFetching}
                  height={h - CHART_EXTRAS}
                />
              )
            }
          </FillHeight>
        </div>
      )}
    </Workspace>
  );
}
