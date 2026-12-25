import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQueries } from "@tanstack/react-query";
import { categoryLabel, formatNumber, useT, type AppCategory } from "@openkaldera/app-sdk";
import {
  ApiError,
  appendPoll,
  fetchSeries,
  rates,
  useArchiveWatermarks,
  useHealth,
  useIncidentHistory,
  useStreams,
  type HealthReport,
  type Poll,
} from "@openkaldera/sdk";
import { hasGeo, siteLabel, useNetwork, type NetworkDocument } from "@openkaldera/registry";
import { ageSeconds, ageText, Container, ErrorState, type Freshness, GeoMap, ListFilter, Loading, type MapLink, type MapPoint, PageHeader, Pager, PipelineStrip, shortDuration, Sparkline, StatusBadge, StatusLegend, Table, Td, textMatches, Th, Timeline, useNow, usePaged, Verdict } from "@openkaldera/ui";
import { overviewMessages } from "./messages";
import { incidentSpans, LAYER_APP, layerStates, siteStates, stationStates, verdict, type LayerId, type StationState } from "./situation";

type T = ReturnType<typeof useT<keyof (typeof overviewMessages)["en"]>>;

function layerName(layer: string): string {
  try {
    return categoryLabel(layer as AppCategory);
  } catch {
    return layer;
  }
}


function verdictText(t: T, v: ReturnType<typeof verdict>): string {
  if (v.status === "unknown") return t("verdictUnknown");
  if (v.blind > 0) return t("verdictBlind", { blind: v.blind, stations: v.stations });
  if (v.late > 0) return t("verdictLate", { late: v.late });
  if (v.open > 0) return t("verdictIncidents", { open: v.open });
  return t("verdictOk", { stations: v.stations });
}

const forbidden = (err: unknown) => err instanceof ApiError && err.status === 403;

/** The situation board: verdict → layers → map → last 24 h → trends → stations. ?wall=1 for screens. */
export function Overview() {
  const t = useT(overviewMessages);
  const [params] = useSearchParams();
  const wall = params.get("wall") === "1";
  const health = useHealth();
  const net = useNetwork();
  const now = useNow();

  if (health.isPending) return <Loading label={t("loading")} />;
  return (
    <>
      <PageHeader title={t("title")} description={wall ? undefined : t("description")} actions={wall ? undefined : <Link to="?wall=1" className="text-sm font-medium text-link hover:underline">{t("wall")}</Link>} />
      {forbidden(health.error) ? (
        <Verdict status="unknown">{t("healthForbidden")}</Verdict>
      ) : health.isError ? (
        <>
          <Verdict status="unknown">{t("healthUnavailable")}</Verdict>
          <ErrorState error={health.error} onRetry={() => health.refetch()} />
        </>
      ) : (
        <Board report={health.data} doc={net.data} now={now} wall={wall} />
      )}
    </>
  );
}

function Board({ report, doc, now, wall }: { report: HealthReport; doc: NetworkDocument | undefined; now: number; wall: boolean }) {
  const t = useT(overviewMessages);
  const stations = useMemo(() => stationStates(report, now), [report, now]);
  const v = verdict(report, stations);
  return (
    <>
      <div className={wall ? "sticky top-0 z-10 bg-canvas pt-1" : undefined}>
        <Verdict
          status={v.status}
          detail={v.lowest ? t("verdictDetailLayer", { layer: layerName(v.lowest) }) : t("verdictDetailNone", { time: shortDuration(ageSeconds(report.at, now) ?? 0) })}
        >
          {verdictText(t, v)}
        </Verdict>
      </div>
      <Container title={t("layers")} description={wall ? undefined : t("layersDescription")}>
        <LayerPipeline report={report} />
      </Container>
      <div className={`mt-6 grid gap-6 ${wall ? "xl:grid-cols-[3fr_2fr]" : "xl:grid-cols-[3fr_2fr]"}`}>
        <Container title={t("map")} description={wall ? undefined : t("mapDescription")}>
          <SituationMap doc={doc} report={report} stations={stations} now={now} />
        </Container>
        <div className="flex flex-col gap-6">
          <Container title={t("incidents")} description={wall ? undefined : t("incidentsDescription")}>
            <IncidentTimeline report={report} now={now} />
          </Container>
          <Container title={t("trends")} description={wall ? undefined : t("trendsDescription")}>
            <Trends />
          </Container>
        </div>
      </div>
      {!wall && (
        <div className="mt-6">
          <StationList stations={[...stations.values()]} />
        </div>
      )}
    </>
  );
}

/** The six layers left to right, each with its open incidents; a layer opens the app that owns it. */
export function LayerPipeline({ report }: { report: HealthReport }) {
  const t = useT(overviewMessages);
  const navigate = useNavigate();
  return (
    <PipelineStrip
      label={t("layers")}
      stages={layerStates(report).map((l) => ({
        id: l.layer,
        label: layerName(l.layer),
        sublabel: t("layerOpen", { count: l.open }),
        status: l.status,
        href: LAYER_APP[l.layer as LayerId],
        onActivate: () => navigate(LAYER_APP[l.layer as LayerId]),
      }))}
    />
  );
}

const LEGEND: Record<Freshness, "legendOk" | "legendLate" | "legendStopped" | "legendUnknown"> = { ok: "legendOk", late: "legendLate", stopped: "legendStopped", unknown: "legendUnknown" };

function SituationMap({ doc, report, stations, now }: { doc: NetworkDocument | undefined; report: HealthReport; stations: Map<string, StationState>; now: number }) {
  const t = useT(overviewMessages);
  const navigate = useNavigate();
  const { points, links } = useMemo(() => {
    if (!doc) return { points: [] as MapPoint[], links: [] as MapLink[] };
    const sites = siteStates(doc, stations, report);
    const points: MapPoint[] = [];
    for (const s of doc.sites) {
      if (!hasGeo(s.placement) || !sites.has(s.id)) continue;
      const st = sites.get(s.id)!;
      points.push({
        id: s.id,
        name: siteLabel(s),
        kind: s.kind === "station" ? "station" : s.kind === "post" ? "post" : "office",
        lon: s.placement.lon,
        lat: s.placement.lat,
        status: "facility",
        freshness: st.status,
        detail: st.age !== null ? ageText(st.age, st.status) : undefined,
      });
    }
    for (const v of doc.volcanoes) if (hasGeo(v.placement)) points.push({ id: v.id, name: v.display_name, kind: "volcano", lon: v.placement.lon, lat: v.placement.lat, status: "facility" });
    const ids = new Set(points.map((p) => p.id));
    const links: MapLink[] = doc.links.filter((l) => ids.has(l.from_site_id) && ids.has(l.to_site_id)).map((l) => ({ id: l.id, fromId: l.from_site_id, toId: l.to_site_id, kind: l.kind }));
    return { points, links };
    // `now` refreshes the ages in the point names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, report, stations, now]);
  if (points.length === 0) return <p className="text-sm text-fg-muted">{t("mapNoGeo")}</p>;
  return (
    <div className="flex flex-col gap-3">
      <GeoMap label={t("mapLabel")} points={points} links={links} hiddenCount={0} onSelect={(id) => navigate(doc?.volcanoes.some((v) => v.id === id) ? "/network" : `/network/sites/${encodeURIComponent(id)}`)} />
      <StatusLegend label={t("map")} items={(["ok", "late", "stopped", "unknown"] as Freshness[]).map((s) => ({ status: s, text: t(LEGEND[s]) }))} />
    </div>
  );
}

function IncidentTimeline({ report, now }: { report: HealthReport; now: number }) {
  const t = useT(overviewMessages);
  const history = useIncidentHistory();
  const spans = incidentSpans(report.open, history.data ?? [], now);
  if (spans.length === 0) return <p className="text-sm text-fg-muted">{t("noIncidents")}</p>;
  return (
    <Timeline
      label={t("incidents")}
      from={now - 24 * 3600_000}
      to={now}
      lanes={spans.slice(0, 12).map((s) => ({
        key: s.key,
        label: t("incidentLabel", { kind: s.incident.root.kind, id: s.incident.root.id }),
        segments: [
          {
            start: s.start,
            end: s.end,
            status: s.open ? "stopped" : "late",
            label: s.open
              ? t("incidentOpen", { time: shortDuration((now - s.start) / 1000), reason: s.incident.reason })
              : t("incidentResolved", { time: shortDuration((now - (s.end ?? now)) / 1000), duration: shortDuration(((s.end ?? now) - s.start) / 1000), reason: s.incident.reason }),
          },
        ],
      }))}
    />
  );
}

/** Archive throughput (from the archive's cumulative counter, polled) and RSAM per station over 6 h. */
function Trends() {
  const t = useT(overviewMessages);
  const archive = useArchiveWatermarks();
  const polls = useRef<Poll[]>([]);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!archive.data) return;
    const next = appendPoll(polls.current, { at: archive.dataUpdatedAt, counters: { added: archive.data.archive.Added } });
    if (next !== polls.current) {
      polls.current = next;
      bump((n) => n + 1);
    }
  }, [archive.data, archive.dataUpdatedAt]);
  const archiveRates = rates(polls.current, "added").map((r) => r.perSecond);

  const streams = useStreams();
  const rsam = (streams.data ?? []).filter((s) => s.location === "RS" && s.channel === "UXZ").slice(0, 8);
  const [win] = useState(() => {
    const end = new Date();
    return { start: new Date(end.getTime() - 6 * 3600_000).toISOString(), end: end.toISOString() };
  });
  const series = useQueries({
    queries: rsam.map((s) => ({ queryKey: ["situation-rsam", s.sid, win.start], queryFn: () => fetchSeries({ sid: s.sid, start: win.start, end: win.end, maxPoints: 72 }), staleTime: 60_000 })),
  });

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="mb-1 flex items-baseline justify-between gap-2 text-xs text-fg-muted">
          <span>{t("archiveRate")}</span>
          {archiveRates.length > 0 && <span className="font-medium tabular-nums text-fg">{formatNumber(archiveRates.at(-1) ?? 0, { maximumFractionDigits: 1 })}</span>}
        </p>
        {archiveRates.length > 0 ? <Sparkline values={archiveRates} label={t("archiveRate")} width={320} /> : <p className="text-xs text-fg-muted">{t("collecting")}</p>}
      </div>
      {rsam.length === 0 ? (
        <p className="text-xs text-fg-muted">{t("rsamNone")}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {rsam.map((s, i) => {
            const pts = series[i]?.data?.points ?? [];
            const values = pts.map((p) => (p.min + p.max) / 2);
            return (
              <li key={s.sid}>
                <Link to={`/rsam?station=${encodeURIComponent(s.station)}`} className="block rounded-md p-1 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
                  <span className="mb-1 flex items-baseline justify-between gap-2 text-xs text-fg-muted">
                    <span>{t("rsam", { station: s.station })}</span>
                    {values.length > 0 && <span className="font-medium tabular-nums text-fg">{formatNumber(values.at(-1)!, { notation: "compact", maximumFractionDigits: 1 })}</span>}
                  </span>
                  <Sparkline values={values} label={t("rsam", { station: s.station })} width={150} formatValue={(v) => formatNumber(v, { notation: "compact", maximumFractionDigits: 1 })} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const HOP_KEY = { gateway: "hop_gateway", ingest: "hop_ingest", archive: "hop_archive" } as const;

function StationList({ stations }: { stations: StationState[] }) {
  const t = useT(overviewMessages);
  const order: Freshness[] = ["stopped", "unknown", "late", "ok"];
  const rows = [...stations].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.key.localeCompare(b.key));
  const [query, setQuery] = useState("");
  const { rows: shown, pager } = usePaged(rows.filter((s) => textMatches(query, `${s.key} ${s.rootCause ?? ""}`)), query);
  return (
    <Container title={t("stations")} description={t("stationsDescription")} actions={<ListFilter count={rows.length} value={query} onChange={setQuery} />} flush>
      <Table label={t("stations")}>
        <thead>
          <tr>
            <Th>{t("station")}</Th>
            <Th>{t("state")}</Th>
            <Th>{t("newest")}</Th>
            <Th>{t("stopsAt")}</Th>
            <Th>{t("rootCause")}</Th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.key}>
              <Td>
                <Link to={`/stations/${encodeURIComponent(s.station)}`} className="font-mono font-medium text-link hover:underline">
                  {s.key}
                </Link>
              </Td>
              <Td>
                <StatusBadge status={s.status} />
              </Td>
              <Td>{ageText(s.age, s.status)}</Td>
              <Td>{s.stopsAt ? t(HOP_KEY[s.stopsAt as keyof typeof HOP_KEY] ?? "hop_archive") : ""}</Td>
              <Td mono>{s.rootCause ?? ""}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pager {...pager} noun={t("stationsNoun")} />
    </Container>
  );
}

/** The situation strip on console home: verdict, the six layers, open incidents, and a way in. */
export function SituationStrip() {
  const t = useT(overviewMessages);
  const health = useHealth();
  const now = useNow();
  if (health.isPending) return <Loading label={t("loading")} />;
  // Those who may not read the platform's health get no strip, rather than a warning about the service.
  if (forbidden(health.error)) return null;
  if (health.isError) return <Verdict status="unknown">{t("healthUnavailable")}</Verdict>;
  const stations = stationStates(health.data, now);
  const v = verdict(health.data, stations);
  return (
    <section aria-labelledby="situation-strip">
      <h2 id="situation-strip" className="sr-only">
        {t("stripTitle")}
      </h2>
      <Verdict
        status={v.status}
        detail={t("stripIncidents", { count: v.open })}
        actions={
          <Link to="/overview" className="text-sm font-medium text-link hover:underline">
            {t("stripOpen")}
          </Link>
        }
      >
        {verdictText(t, v)}
      </Verdict>
      <LayerPipeline report={health.data} />
    </section>
  );
}
