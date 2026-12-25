import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatBytes, useT } from "@openkaldera/app-sdk";
import { parseSid } from "@openkaldera/sdk";
import { hasGeo, useNetwork } from "@openkaldera/registry";
import { ageSeconds, ageText, BatteryGlyph, Container, type Freshness, GeoMap, ListFilter, Loading, type MapPoint, PageHeader, Pager, shortDuration, Sparkline, StatusGlyph, StatusLegend, textMatches, usePaged, Verdict } from "@openkaldera/ui";
import { stationsMessages } from "./messages";
import { batteryState, verdict, type Sample, type StationView } from "./model";
import { flagKind } from "./flags";
import { useStationViews } from "./stationData";
import { LEGEND } from "./text";

/** Stations: verdict → map → tiles → agents list. */
export function Stations() {
  const t = useT(stationsMessages);
  const { views, now, pending, agentHistory } = useStationViews();
  const net = useNetwork();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const order = ["stopped", "late", "unknown", "ok"];
  const tiles = views
    .filter((x) => textMatches(query, `${x.code} ${x.site?.display_name ?? ""}`))
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.code.localeCompare(b.code));
  const { rows, pager } = usePaged(tiles, query, 24);
  if (pending) return <Loading label={t("loadingStations")} />;
  const v = verdict(views);
  const needs = views.filter((x) => x.state === "stopped").length;
  const late = views.filter((x) => x.state === "late" || x.state === "unknown").length;
  const headline =
    v.status === "unknown" ? t("verdictUnknown") : needs > 0 ? t("verdictStopped", { count: needs }) : late > 0 ? t("verdictLate", { count: late }) : t("verdictOk", { total: v.total });
  const points: MapPoint[] = views
    .filter((x) => x.site && hasGeo(x.site.placement))
    .map((x) => ({
      id: x.code,
      name: x.code,
      kind: "station",
      lon: (x.site!.placement as { lon: number }).lon,
      lat: (x.site!.placement as { lat: number }).lat,
      status: "facility",
      freshness: x.state,
      detail: x.dataAge !== null ? ageText(x.dataAge, x.dataState ?? "ok") : undefined,
    }));
  for (const vol of net.data?.volcanoes ?? []) if (hasGeo(vol.placement)) points.push({ id: vol.id, name: vol.display_name, kind: "volcano", lon: vol.placement.lon, lat: vol.placement.lat, status: "facility" });

  return (
    <>
      <PageHeader title={t("stations")} description={t("boardDescription")} />
      <Verdict
        status={v.status}
        detail={t("verdictDetail", { sending: v.sending, withData: views.filter((x) => x.dataState !== null).length, up: v.agentsUp, agents: v.agents, backlog: formatBytes(v.backlog) })}
      >
        {headline}
      </Verdict>
      <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-[2fr_3fr]">
        <Container title={t("mapTitle")}>
          {points.length > 0 ? (
            <div className="flex flex-col gap-[var(--d-gap-s)]">
              <GeoMap label={t("mapLabel")} points={points} links={[]} hiddenCount={0} onSelect={(id) => !net.data?.volcanoes.some((v) => v.id === id) && navigate(`/stations/${encodeURIComponent(id)}`)} />
              <StatusLegend label={t("mapTitle")} items={(["ok", "late", "stopped", "unknown"] as Freshness[]).map((s) => ({ status: s, text: t(LEGEND[s]) }))} />
            </div>
          ) : (
            <p className="text-sm text-fg-muted">{t("noStationsRegistered")}</p>
          )}
        </Container>
        <Container title={t("tilesTitle")} actions={<ListFilter count={views.length} value={query} onChange={setQuery} />}>
          <ul className="grid gap-[var(--d-gap-s)] sm:grid-cols-2 2xl:grid-cols-3">
            {rows.map((x) => (
              <li key={x.code}>
                <StationTile view={x} now={now} backlog={agentHistory.get(x.code) ?? []} />
              </li>
            ))}
          </ul>
          {views.length > 24 && <Pager page={pager.page} pageSize={pager.pageSize} total={pager.total} onPage={pager.onPage} noun={t("stations").toLowerCase()} />}
        </Container>
      </div>
    </>
  );
}

function StationTile({ view: x, now, backlog }: { view: StationView; now: number; backlog: Sample[] }) {
  const t = useT(stationsMessages);
  // Faults and warnings first; information last and muted (never shown as a problem).
  const top = x.flags.slice(0, 2);
  const more = x.flags.length - top.length;
  return (
    <Link
      to={`/stations/${encodeURIComponent(x.code)}`}
      className={`flex h-full flex-col gap-1.5 rounded-lg border-2 p-[min(0.75rem,var(--d-pad))] hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent ${x.state === "stopped" ? "border-bad" : x.state === "late" ? "border-warn" : x.state === "unknown" ? "border-dashed border-line" : "border-line"}`}
    >
      <span className="flex items-center gap-2">
        <StatusGlyph status={x.state} />
        <span className="font-mono font-semibold text-fg">{x.code}</span>
        <span className="truncate text-xs text-fg-muted">{x.site && x.site.display_name !== x.code ? x.site.display_name : ""}</span>
        {x.soh && (
          <span className="ms-auto">
            <BatteryGlyph volts={x.soh.battery_v} state={batteryState(x.soh)} />
          </span>
        )}
      </span>
      <span className="text-xs text-fg-muted">{x.dataState ? t("tileData", { age: ageText(x.dataAge, x.dataState) }) : t("tileNoData")}</span>
      {x.link && <span className="text-xs font-medium text-bad">{t("behindLink", { link: x.link.root.id })}</span>}
      {x.gps && !x.gps.locked && <span className="text-xs font-medium text-bad">{t("gpsUnlocked", { time: shortDuration(ageSeconds(x.gps.since, now) ?? 0) })}</span>}
      {x.sohFlags
        .filter((f) => f.severity !== "info")
        .slice(0, 2)
        .map((f) => (
          <span key={`soh-${f.kind}`} className={`text-xs ${f.severity === "fault" ? "font-medium text-bad" : "text-warn"}`}>
            {flagKind(t, f.kind)}
          </span>
        ))}
      {top.map((f) => (
        <span key={`${f.sid}-${f.kind}`} className={`text-xs ${f.severity === "fault" ? "font-medium text-bad" : f.severity === "warning" ? "text-warn" : "text-fg-muted"}`}>
          {t("flagOn", { kind: flagKind(t, f.kind), channel: parseSid(f.sid)?.channel ?? f.sid })}
        </span>
      ))}
      {more > 0 && <span className="text-xs text-fg-muted">{t("flagsMore", { count: more })}</span>}
      <span className="mt-auto flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span>
          {x.agent ? (x.agentState === "unknown" ? t("tileAgentNever") : t("tileAgent", { time: shortDuration(ageSeconds(x.agent.last_seen, now) ?? 0) })) : t("tileNoAgent")}
        </span>
        {x.agent && backlog.length > 1 && <Sparkline values={backlog.map((s) => s.pending)} label={t("tileBacklog", { station: x.code })} width={80} height={20} formatValue={(v) => formatBytes(v)} />}
      </span>
    </Link>
  );
}
