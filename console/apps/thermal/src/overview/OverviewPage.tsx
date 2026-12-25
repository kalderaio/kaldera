import { Link } from "react-router";
import { Camera as CameraIcon, Flame, Layers, Thermometer } from "lucide-react";
import { formatRelative, useShell } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, Flashbar, Loading, Sparkline, StatTile, useNow } from "@openkaldera/ui";
import { useHotspots, useOverview, useVolcanoes, useVrp } from "../api/client";
import { FRAME_ROI, type Alarm, type Camera, type Overview } from "../api/schemas";
import { ThermalPage, useTT, useVolcano, type Volcano } from "../shared/frame";
import { degC, LevelBadge, metricOf, mw, Panel, roiName, roiState, STATE_COLOR } from "../shared/ui";
import { HotspotMap, MapKey } from "../visual/HotspotMap";
import { ThermalFrame } from "../visual/ThermalFrame";
import { VrpChart, VrpKey } from "../visual/VrpChart";

const DAY = 86_400_000;

export function OverviewPage() {
  const t = useTT();
  const { volcano } = useVolcano();
  const o = useOverview(volcano?.id ?? null);
  const now = useNow(30_000);
  const body = (() => {
    if (o.error) return <ErrorState error={o.error} onRetry={() => void o.refetch()} />;
    if (!o.data || !volcano) return <Loading label={t("loading")} />;
    return (
      <div className="flex flex-col gap-[min(1.25rem,var(--d-gap-l))]">
        <AlarmStrip alarms={o.data.alarms} now={now} />
        <Tiles o={o.data} now={now} />
        <div className="grid items-start gap-[min(1.25rem,var(--d-gap-l))] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Panel id="th-cameras" title={t("camerasTitle")}>
            {o.data.cameras.length === 0 ? (
              <EmptyState title={t("noCameras")} description={t("noCamerasBody")} headingLevel={3} />
            ) : (
              <ul className={`grid gap-[var(--d-gap)] ${o.data.cameras.length > 1 ? "md:grid-cols-2" : ""}`}>
                {o.data.cameras.map((c) => <CameraTile key={c.sid} cam={c} now={now} wide={o.data.cameras.length === 1} />)}
              </ul>
            )}
          </Panel>
          <Satellite volcano={volcano} o={o.data} now={now} />
        </div>
      </div>
    );
  })();
  return <ThermalPage title={t("overviewTitle")} description={volcano ? t("overviewDescription", { volcano: volcano.name }) : undefined}>{body}</ThermalPage>;
}

export function AlarmStrip({ alarms, now }: { alarms: Alarm[]; now: number }) {
  const t = useTT();
  if (alarms.length === 0) return <Flashbar tone="ok" title={t("allQuiet")}>{t("allQuietBody")}</Flashbar>;
  return (
    <section aria-label={t("alarmsNow")} className="grid gap-[var(--d-gap-s)] lg:grid-cols-2 2xl:grid-cols-3">
      {alarms.map((a) => (
        <div key={a.id} className={`flex flex-col gap-1 rounded-xl border-2 bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] shadow-card ${a.level === "warning" ? "border-bad" : "border-warn"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-subheading text-fg">{t(`ak_${a.kind}`)}</h2>
            <LevelBadge level={a.level} />
            <span className="ms-auto text-xs text-fg-muted">{formatRelative(a.at, now)}</span>
          </div>
          <p className="text-sm text-fg">{a.detail}</p>
          {a.camera ? <Link to={`/thermal/cameras/${encodeURIComponent(a.camera)}`} className="text-xs text-link hover:underline">{t("openCamera")}</Link> : <Link to="/thermal/hotspots" className="text-xs text-link hover:underline">{t("openHotspots")}</Link>}
        </div>
      ))}
    </section>
  );
}

function Tiles({ o, now }: { o: Overview; now: number }) {
  const t = useTT();
  const hottest = o.cameras.flatMap((c) => c.rois.filter((r) => r.id !== FRAME_ROI && r.latest).map((r) => ({ c, r, v: metricOf(r.latest!, r.metric) }))).sort((a, b) => b.v - a.v)[0];
  const stale = o.cameras.filter((c) => !c.latest_frame || now - Date.parse(c.latest_frame.at) > 3_600_000).length;
  const hs = o.hotspots;
  const hotAlarm = o.alarms.find((a) => a.kind === "hotspot");
  const roiAlarm = o.alarms.find((a) => a.kind !== "hotspot");
  return (
    <section aria-label={t("tilesLabel")} className="grid grid-cols-2 gap-[var(--d-gap-s)] lg:grid-cols-4">
      <StatTile icon={Thermometer} label={t("tileHottest")} value={hottest ? degC(hottest.v) : "—"} hint={hottest ? `${roiName(t, hottest.r)} · ${hottest.c.label}` : t("tileHottestNone")}
        tone={roiAlarm ? (roiAlarm.level === "warning" ? "bad" : "warn") : "neutral"} />
      <StatTile icon={CameraIcon} label={t("tileCameras")} value={String(o.cameras.length)} hint={stale ? t("tileCamerasStale", { n: stale }) : t("tileCamerasOk")} tone={stale ? "warn" : "neutral"} />
      <StatTile icon={Flame} label={t("tileHotspots")} value={String(hs.count_24h)} hint={t("tileHotspotsHint", { week: hs.count_7d, vrp: mw(hs.peak_vrp_7d_mw) })}
        tone={hotAlarm ? (hotAlarm.level === "warning" ? "bad" : "warn") : "neutral"} />
      <StatTile icon={Layers} label={t("tileInsar")} value={String(o.insar_datasets)} hint={<Link to="/deformation/insar" className="text-link hover:underline">{t("tileInsarHint")}</Link>} />
    </section>
  );
}

/** Wide: the only camera, its frame beside the regions so the panel is not half empty. */
function CameraTile({ cam, now, wide }: { cam: Camera; now: number; wide: boolean }) {
  const t = useTT();
  const f = cam.latest_frame;
  const rois = cam.rois.filter((r) => r.id !== FRAME_ROI || cam.rois.length === 1);
  const to = `/thermal/cameras/${encodeURIComponent(cam.sid)}`;
  return (
    <li className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <Link to={to} className="type-subheading text-fg hover:underline">{cam.label}</Link>
        <span className="text-xs text-fg-muted">{cam.station}</span>
        <span className="ms-auto text-xs text-fg-muted">{f ? formatRelative(f.at, now) : t("noFrame")}</span>
      </div>
      <div className={wide ? "grid items-start gap-[var(--d-gap)] md:grid-cols-2" : "flex flex-col gap-2"}>
        <div className="flex min-w-0 flex-col gap-2">
          <Link to={to} aria-label={t("openCameraNamed", { camera: cam.label })} className="block rounded-lg focus-visible:outline-2 focus-visible:outline-accent">
            <ThermalFrame sid={cam.sid} sha256={f?.status === "ok" ? f.sha256 : null} rois={cam.rois} label={cam.label} compact />
          </Link>
          {f?.status === "failed" && <p className="text-xs text-bad">{t("frameFailed", { error: f.error })}</p>}
        </div>
        <ul className="flex min-w-0 flex-col divide-y divide-line">
          {rois.map((r) => {
            const st = roiState(r, r.latest);
            return (
              <li key={r.id} className="flex items-center gap-2 py-1.5">
                <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ background: STATE_COLOR[st] }} />
                <span className="min-w-0 flex-1 truncate text-sm text-fg">{roiName(t, r)}</span>
                <Sparkline values={r.spark.map((p) => p[1])} label={t("sparkLabel", { region: roiName(t, r) })} width={96} height={24} tone={st === "hot" ? "bad" : st === "anomalous" ? "warn" : "accent"} />
                <span className={`w-16 text-end text-sm font-semibold tabular-nums ${st === "hot" ? "text-bad" : "text-fg"}`}>{r.latest ? degC(metricOf(r.latest, r.metric)) : "—"}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </li>
  );
}

function Satellite({ volcano, o, now }: { volcano: Volcano; o: Overview; now: number }) {
  const t = useTT();
  const from = new Date(Math.floor((now - 7 * DAY) / 3_600_000) * 3_600_000).toISOString();
  const from30 = new Date(Math.floor((now - 30 * DAY) / DAY) * DAY).toISOString();
  const hs = useHotspots(volcano.id, from);
  const vrp = useVrp(volcano.id, from30);
  const vols = useVolcanoes();
  const warning = vols.data?.find((v) => v.id === volcano.id)?.tuning.alarm.warning_vrp_mw ?? null;
  const base = useShell().app?.basePath ?? "/thermal";
  return (
    <div className="flex min-w-0 flex-col gap-[min(1.25rem,var(--d-gap-l))]">
      <Panel id="th-map" title={t("mapTitle")} actions={<Link to={`${base}/hotspots`} className="text-sm text-link hover:underline">{t("openHotspots")}</Link>}>
        {hs.error ? <ErrorState error={hs.error} onRetry={() => void hs.refetch()} /> : !hs.data ? <Loading label={t("loading")} /> : (
          <>
            <HotspotMap volcano={volcano} radiusKm={o.hotspots.radius_km} hotspots={hs.data.hotspots} now={now} height={320} />
            <div className="mt-2"><MapKey /></div>
          </>
        )}
      </Panel>
      <Panel id="th-vrp" title={t("vrpTitle")}>
        {vrp.error ? <ErrorState error={vrp.error} onRetry={() => void vrp.refetch()} /> : !vrp.data ? <Loading label={t("loading")} /> : (
          <>
            <VrpChart vrp={vrp.data} warning={warning} height={160} />
            <div className="mt-2"><VrpKey /></div>
          </>
        )}
      </Panel>
    </div>
  );
}
