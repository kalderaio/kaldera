import { useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { CloudRain, Radio, Waves, Gauge as GaugeIcon } from "lucide-react";
import { formatRelative } from "@openkaldera/app-sdk";
import { HazardFailed, HazardLegend, HazardToggle, useHazardMaps } from "@openkaldera/registry";
import { EmptyState, ErrorState, Flashbar, Loading, StatTile, useNow } from "@openkaldera/ui";
import { SEVERITY } from "../api/schemas";
import { AlarmActions } from "../alarms/AlarmActions";
import { CatchmentMap, MapLegend } from "../shared/CatchmentMap";
import { LaharPage, useLaharPermissions, useLT } from "../shared/frame";
import { reasonText } from "../shared/reasons";
import { AlarmBadge, alarmStyle, mm, useMinutesText } from "../shared/ui";
import { riverGauges, useLaharData, type LaharData } from "../shared/useLaharData";
import { RiverSchematic } from "../shared/RiverSchematic";
import { RiverCard } from "./RiverCard";

export function OverviewPage() {
  const t = useLT();
  const q = useLaharData();
  const now = useNow(30_000);
  const [selected, setSelected] = useState<string | null>(null);
  const hazards = useHazardMaps(q.volcano ? [q.volcano.id] : []);
  const [zones, setZones] = useState(true);
  const shown = zones ? hazards.maps : [];
  const body = (() => {
    if (q.noVolcano) return <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />;
    if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
    if (q.pending || !q.data) return <Loading label={t("loading")} />;
    const d = q.data;
    if (d.rivers.length === 0) return <NoRivers />;
    return (
      <div className="flex flex-col gap-6">
        <ActiveAlerts d={d} now={now} />
        <Tiles d={d} />
        <RiverLines d={d} now={now} />
        <section aria-label={t("mapSection")} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 sm:max-xl:[&>*:last-child:nth-child(even)]:col-span-2">
          <div className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card sm:col-span-2 xl:row-span-2">
            <CatchmentMap
              hazards={shown}
              now={now}
              selected={selected}
              onSelect={(id) => setSelected(selected === id ? null : id)}
              data={{ volcano: d.volcano, rivers: d.rivers, alarms: d.overview.alarms, points: d.points, gauges: d.gauges, gaugeStatus: d.overview.gauges, detectors: d.detectors, detectorStatus: d.overview.detectors, events: d.events }}
            />
            <div className="mt-3 flex flex-col gap-3">
              <MapLegend />
              {hazards.failed && <HazardFailed />}
              {hazards.maps.length > 0 && (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0"><HazardLegend maps={shown} compact /></div>
                  <div className="ms-auto shrink-0"><HazardToggle on={zones} onChange={setZones} /></div>
                </div>
              )}
            </div>
          </div>
            {[...d.rivers]
              .sort((a, b) => SEVERITY[d.overview.alarms.find((x) => x.river_id === b.id)?.state ?? "normal"] - SEVERITY[d.overview.alarms.find((x) => x.river_id === a.id)?.state ?? "normal"])
              .map((r) => (
                <RiverCard key={r.id} d={d} river={r} selected={selected === r.id} onSelect={() => setSelected(selected === r.id ? null : r.id)} />
              ))}
        </section>
      </div>
    );
  })();
  return (
    <LaharPage title={t("overviewTitle")} description={q.volcano ? t("overviewDescription", { volcano: q.volcano.name }) : undefined}>
      {body}
    </LaharPage>
  );
}

function NoRivers() {
  const t = useLT();
  const perms = useLaharPermissions();
  return (
    <EmptyState
      title={t("noRivers")}
      description={t("noRiversBody")}
      headingLevel={2}
      action={perms.can("lahar.settings.update") ? <Link to="/lahar/settings" className="text-link hover:underline">{t("openSettings")}</Link> : undefined}
    />
  );
}

function ActiveAlerts({ d, now }: { d: LaharData; now: number }) {
  const t = useLT();
  const minutes = useMinutesText();
  const active = d.overview.alarms.filter((a) => a.state !== "normal").sort((a, b) => SEVERITY[b.state] - SEVERITY[a.state] || a.since.localeCompare(b.since));
  if (active.length === 0) return <Flashbar tone="ok" title={t("allNormal")}>{t("allNormalBody", { n: d.rivers.length })}</Flashbar>;
  return (
    <section aria-labelledby="lh-active" className="flex flex-col gap-3">
      <h2 id="lh-active" className="type-heading text-fg">{t("activeAlerts", { n: active.length })}</h2>
      <ul className="grid gap-3 lg:grid-cols-2">
        {active.map((a) => {
          const river = d.rivers.find((r) => r.id === a.river_id)!;
          const event = a.flow_event_id ? d.events.find((e) => e.id === a.flow_event_id) ?? null : null;
          const points = d.points.filter((p) => p.river_id === river.id);
          const next = event?.arrivals.find((x) => !x.passed && points.find((p) => p.id === x.point_id)?.kind === "village");
          const nextPoint = next ? points.find((p) => p.id === next.point_id) : null;
          return (
            <li key={a.river_id} className={clsx("flex min-w-0 flex-col gap-3 rounded-xl border-2 bg-surface p-4 shadow-card", alarmStyle(a.state).ring)}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <h3 className="type-subheading text-fg">{river.display_name}</h3>
                  <AlarmBadge state={a.state} size="lg" />
                </div>
                <span className="text-xs text-fg-muted">{t("since", { when: formatRelative(a.since, now) })}</span>
              </div>
              {nextPoint && next && (
                <p className="flex items-center gap-2 rounded-md bg-bad-soft px-3 py-2 text-sm font-semibold text-bad">
                  <Waves aria-hidden className="size-4 shrink-0" />
                  {t("frontEta", { place: nextPoint.display_name, time: minutes(Date.parse(next.eta) - now) })}
                </p>
              )}
              <ul className="flex flex-col gap-0.5 text-sm text-fg">
                {a.reasons.slice(0, 3).map((r) => (
                  <li key={`${r.kind}-${r.detector_id}`}>{reasonText(t, r, d.detectors)}</li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-3 text-sm">
                  {event && <Link to={`/lahar/flow/events/${event.id}`} className="text-link hover:underline">{t("openDetection")}</Link>}
                  <Link to={`/lahar/alarms?river=${river.id}`} className="text-link hover:underline">{t("openAlarm")}</Link>
                  {a.warnings[0] && <span className="text-xs text-fg-muted">{t("lastWarning", { when: formatRelative(a.warnings[0].at, now) })}</span>}
                </div>
                <AlarmActions river={river} alarm={a} points={points} event={event} volcano={d.volcano.name} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Tiles({ d }: { d: LaharData }) {
  const t = useLT();
  const g = d.overview.gauges;
  const wettest = [...g].sort((a, b) => b.intensity_mm_h - a.intensity_mm_h)[0];
  const wettestGauge = wettest ? d.gauges.find((x) => x.id === wettest.gauge_id) : undefined;
  const reporting = g.filter((x) => x.state === "reporting").length;
  const flowing = d.overview.detectors.filter((x) => x.state === "flow").length;
  const offline = d.overview.detectors.filter((x) => x.state === "offline").length;
  const pending = d.events.filter((e) => e.status === "pending").length;
  return (
    <section aria-label={t("tilesLabel")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatTile icon={CloudRain} label={t("tileRainNow")} value={`${mm(wettest?.intensity_mm_h ?? 0)} mm/h`} hint={wettestGauge ? t("tileRainNowHint", { gauge: wettestGauge.display_name }) : undefined} tone={wettest && wettest.intensity_mm_h >= 20 ? "warn" : "neutral"} />
      <StatTile icon={GaugeIcon} label={t("tileGauges")} value={`${reporting}/${g.length}`} hint={t("tileGaugesHint", { n: g.length - reporting })} tone={reporting < g.length ? "warn" : "ok"} />
      <StatTile icon={Radio} label={t("tileDetectors")} value={`${flowing}`} hint={t("tileDetectorsHint", { n: offline })} tone={flowing ? "bad" : "ok"} />
      <StatTile icon={Waves} label={t("tilePending")} value={`${pending}`} hint={pending ? <Link to="/lahar/flow" className="text-link hover:underline">{t("tilePendingHint")}</Link> : t("tilePendingNone")} tone={pending ? "bad" : "neutral"} />
    </section>
  );
}

/** Every river drawn from the summit to the plain, worst first, with what lies along it and any front moving down. */
function RiverLines({ d, now }: { d: LaharData; now: number }) {
  const t = useLT();
  const stateOf = (id: string) => d.overview.alarms.find((a) => a.river_id === id)?.state ?? "normal";
  const rivers = [...d.rivers].sort((a, b) => SEVERITY[stateOf(b.id)] - SEVERITY[stateOf(a.id)]);
  return (
    <section aria-labelledby="lh-lines" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="lh-lines" className="type-heading text-fg">{t("linesTitle")}</h2>
        <p className="text-xs text-fg-muted">{t("linesKey")}</p>
      </div>
      <ul className="flex flex-col divide-y divide-line">
        {rivers.map((r) => {
          const alarm = d.overview.alarms.find((a) => a.river_id === r.id);
          const event = alarm?.flow_event_id ? d.events.find((e) => e.id === alarm.flow_event_id) ?? null : null;
          return (
            <li key={r.id} className="grid gap-x-4 gap-y-1 py-2 md:grid-cols-[10rem_minmax(0,1fr)] md:items-center">
              <div className="flex flex-wrap items-center gap-2 md:flex-col md:items-start">
                <Link to={`/lahar/flow?river=${r.id}`} className="type-subheading text-fg hover:underline">{r.display_name}</Link>
                <AlarmBadge state={stateOf(r.id)} />
              </div>
              <RiverSchematic
                compact
                river={r}
                detectors={d.detectors.filter((x) => x.river_id === r.id)}
                detectorStatus={d.overview.detectors}
                points={d.points.filter((p) => p.river_id === r.id)}
                gauges={riverGauges(d, r.id)}
                event={event}
                now={now}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
