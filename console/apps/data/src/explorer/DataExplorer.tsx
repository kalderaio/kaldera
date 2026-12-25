/** Chart first; raw samples only on demand, a page at a time (the full range is the server's CSV export). */
import { useMemo, useState } from "react";
import { useT } from "@kalderaio/app-sdk";
import { useSearchParams } from "react-router";
import { RefreshCw, Download } from "lucide-react";
import { downloadExport, observationsExportUrl, useObservations, useStationStatus } from "@kalderaio/sdk";
import { Button, Card, CardHeader, EmptyState, ErrorState, Field, PageHeader, Select, TimeSeriesChart } from "@kalderaio/ui";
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
    <>
      <PageHeader
        title={t("dataExplorer")}
        description={t("inspectStationObservationsEvery")}
        actions={
          <>
            <Button onClick={exportCsv} disabled={!station || !channel || exporting}>
              <Download aria-hidden className="size-4" />
              {t("exportCsv")}
            </Button>
            <Button variant="primary" onClick={refresh} disabled={!station || !channel}>
              <RefreshCw aria-hidden className="size-4" />
              {t("query")}
            </Button>
          </>
        }
      />

      <Card className="mb-6 p-4">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label={t("station")}>
            <Select
              value={station}
              onChange={(e) => setParam("station", e.target.value)}
              disabled={stations.length === 0}
              options={stations.length === 0 ? [{ value: "", label: t("noStations") }] : stations.map((s) => ({ value: s.station_id, label: s.station_id }))}
            />
          </Field>
          <Field label={t("channel")}>
            <Select
              value={channel}
              onChange={(e) => setParam("channel", e.target.value)}
              disabled={channels.length === 0}
              options={channels.map((c) => ({ value: c.id, label: `${c.id} (${c.unit})` }))}
            />
          </Field>
          <Field label={t("timeRange")}>
            <Select value={range} onChange={(e) => setParam("range", e.target.value)} options={RANGES.map((r) => ({ value: r.value, label: t(r.label) }))} />
          </Field>
        </div>
      </Card>

      {status.isError && <div className="mb-6"><ErrorState error={status.error} onRetry={() => status.refetch()} /></div>}

      {!query && !status.isPending && (
        <EmptyState title={t("chooseAStationAnd")} description={t("pickAStationAnd")} />
      )}

      {exportError != null && (
        <div className="mb-6">
          <ErrorState error={exportError} onRetry={exportCsv} />
        </div>
      )}

      {query && obs.isError && (
        <div className="mb-6">
          <ErrorState error={obs.error} onRetry={refresh} />
        </div>
      )}

      {query && (
        <>
          <Card>
            <CardHeader
              title={`${station} · ${channel}${channels.find((c) => c.id === channel) ? ` (${channels.find((c) => c.id === channel)?.unit})` : ""}`}
              description={
                obs.data
                  ? obs.data.count >= MAX_POINTS
                    ? t("samplesCapped", { count: obs.data.count, max: MAX_POINTS })
                    : t("samplesIn", { count: obs.data.count })
                  : t("querying")
              }
            />
            <SummaryStrip summary={summary} unit={unit} count={obs.data?.count ?? 0} capped={(obs.data?.count ?? 0) >= MAX_POINTS} />
            <div className="p-4">
              {obs.isPending && queried > 0 ? (
                <div className="h-60 animate-pulse rounded-md bg-surface-2" aria-label={t("loadingSamples")} />
              ) : (
                <TimeSeriesChart
                  data={series}
                  range={chartRange}
                  onRangeChange={(r) => setWin({ from: new Date(r.start * 1000).toISOString(), to: new Date(r.end * 1000).toISOString() })}
                  unit={unit}
                  label={t("at", { channel, station })}
                  loading={obs.isFetching}
                />
              )}
            </div>
          </Card>

          <SamplesTable key={`${station}|${channel}|${win.from}|${win.to}`} rows={rows} loaded={obs.isSuccess} />
        </>
      )}
    </>
  );
}
