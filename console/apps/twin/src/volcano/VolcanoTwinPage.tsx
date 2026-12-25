/**
 * The volcano twin: the volcano drawn as it was at the time shown (terrain, stations, hypocentres at depth, the
 * source model, deformation vectors), its state fused on one time axis below, and a replay slider that moves all of it.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Activity, ArrowUpRight, Gauge, Mountain, Pause, Play, Radio, ShieldAlert, Sigma, Waves } from "lucide-react";
import { formatDateTime, formatNumber } from "@kalderaio/app-sdk";
import { Button, Card, CardHeader, EmptyState, ErrorState, IconButton, Loading, Select, StatTile } from "@kalderaio/ui";
import { useScene, useVolcanoes, useVolcanoState, type Scene, type VolcanoState } from "./api";
import { FusedLanes } from "./FusedLanes";
import { sciText } from "./geometry";
import type { SceneView as ViewKind } from "./layers";
import { SceneView } from "./SceneView";
import { ThermalCard } from "./ThermalCard";
import { levelText } from "./words";
import { useTT } from "../shared/condition";
import { useBase } from "../shared/links";
import { TwinPage } from "../shared/TwinPage";

export const VOLCANO_RANGES = [7, 30, 90] as const;

/** The time shown and the replay window, in the address (?at, ?range) like the network pages. */
export function useVolcanoTime() {
  const [params, setParams] = useSearchParams();
  const at = params.get("at");
  const r = Number(params.get("range"));
  const days = (VOLCANO_RANGES as readonly number[]).includes(r) ? r : 7;
  const set = (key: string, v: string | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (v === null) next.delete(key);
      else next.set(key, v);
      return next;
    }, { replace: true });
  const view = (params.get("view") as ViewKind | null) ?? "3d";
  return {
    at: at && !Number.isNaN(Date.parse(at)) ? at : null,
    setAt: (v: string | null) => set("at", v),
    days,
    setDays: (d: number) => set("range", d === 7 ? null : String(d)),
    view: (["3d", "section", "plan"] as const).includes(view as ViewKind) ? view : "3d",
    setView: (v: ViewKind) => set("view", v === "3d" ? null : v),
  };
}

/** The bin whose end is the first at or after a time; the last bin for now. */
export function binIndex(state: VolcanoState, at: string | null): number {
  const n = state.times.length;
  if (!at || n === 0) return n - 1;
  const step = state.step === "hour" ? 3_600_000 : 86_400_000;
  const t = Date.parse(at);
  const i = state.times.findIndex((s) => Date.parse(s) + step >= t);
  return i < 0 ? n - 1 : i;
}

export function binEnd(state: VolcanoState, i: number): string {
  const step = state.step === "hour" ? 3_600_000 : 86_400_000;
  return new Date(Math.min(Date.parse(state.times[i]!) + step, Date.parse(state.to))).toISOString();
}

export function VolcanoIndex() {
  const t = useTT();
  const base = useBase();
  const vs = useVolcanoes();
  if (vs.isPending) return <TwinPage title={t("vTitle")}><Loading label={t("loading")} /></TwinPage>;
  if (vs.isError) return <TwinPage title={t("vTitle")}><ErrorState error={vs.error} onRetry={() => vs.refetch()} /></TwinPage>;
  if (vs.data.length === 0) return <TwinPage title={t("vTitle")}><EmptyState title={t("vNone")} description={t("vNoneHint")} /></TwinPage>;
  return <Navigate to={`${base}/volcano/${encodeURIComponent(vs.data[0]!.id)}`} replace />;
}

export function VolcanoTwinPage() {
  const t = useTT();
  const base = useBase();
  const nav = useNavigate();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const { at, setAt, days, setDays, view, setView } = useVolcanoTime();
  const vs = useVolcanoes();
  const state = useVolcanoState(id, days);
  const scene = useScene(id, at, days);
  const sliderId = useId();
  const [playing, setPlaying] = useState(false);

  const st = state.data;
  const n = st?.times.length ?? 0;
  const index = st ? binIndex(st, at) : 0;
  const go = (i: number) => {
    if (!st) return;
    if (i >= n - 1) setAt(null);
    else setAt(binEnd(st, Math.max(0, i)));
  };
  useEffect(() => {
    if (!playing) return;
    if (index >= n - 1) {
      setPlaying(false);
      return;
    }
    const h = setTimeout(() => go(index + 1), 700);
    return () => clearTimeout(h);
  }, [playing, index, n]); // eslint-disable-line react-hooks/exhaustive-deps

  const volcano = vs.data?.find((v) => v.id === id) ?? st?.volcano;
  const title = volcano ? t("vTitleOf", { name: volcano.display_name }) : t("vTitle");
  if (state.isError && !st) return <TwinPage title={title}><ErrorState error={state.error} onRetry={() => state.refetch()} /></TwinPage>;
  if (!st) return <TwinPage title={title}><Loading label={t("loading")} /></TwinPage>;
  const live = at === null;
  const query = params.toString() ? `?${params}` : "";

  return (
    <TwinPage
      title={title}
      description={t("vDescription")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {(vs.data?.length ?? 0) > 1 && (
            <Select aria-label={t("vPickVolcano")} value={id} onChange={(e) => nav(`${base}/volcano/${encodeURIComponent(e.target.value)}${query}`)} options={(vs.data ?? []).map((v) => ({ value: v.id, label: v.display_name }))} />
          )}
          <Link to={`${base}/volcano/${encodeURIComponent(id)}/models`} className="inline-flex items-center gap-1 text-sm text-link hover:underline">
            {t("vOpenModels")}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </div>
      }
      toolbar={
        <div role="group" aria-label={t("asOfControls")} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
          <IconButton variant="ghost" size="sm" icon={playing ? Pause : Play} label={playing ? t("asOfPause") : t("asOfPlay")} onClick={() => {
            if (!playing && live) go(0);
            setPlaying(!playing);
          }} />
          <div className="relative min-w-[12rem] flex-1">
            <ActivityStrip state={st} index={index} />
            <label htmlFor={sliderId} className="sr-only">{t("asOfSlider")}</label>
            <input
              id={sliderId}
              type="range"
              min={0}
              max={Math.max(0, n - 1)}
              step={1}
              value={Math.max(0, index)}
              aria-valuetext={index >= n - 1 ? t("asOfLive") : formatDateTime(binEnd(st, index), { dateStyle: "medium", timeStyle: "short" })}
              onChange={(e) => {
                setPlaying(false);
                go(Number(e.target.value));
              }}
              className="mt-1 block w-full accent-[var(--c-accent)]"
            />
          </div>
          <span aria-live="polite" className={live ? "inline-flex min-w-[9rem] items-center gap-1.5 text-sm font-medium text-ok" : "min-w-[9rem] text-sm font-medium tabular-nums text-fg"}>
            {live && <Radio aria-hidden className="size-3.5" />}
            {live ? t("asOfLive") : formatDateTime(at!, { dateStyle: "medium", timeStyle: "short" })}
          </span>
          {!live && <Button size="sm" variant="secondary" onClick={() => { setPlaying(false); setAt(null); }}>{t("asOfGoLive")}</Button>}
          <div className="w-28 shrink-0">
            <Select aria-label={t("asOfRange")} value={String(days)} onChange={(e) => { setPlaying(false); setAt(null); setDays(Number(e.target.value)); }} options={VOLCANO_RANGES.map((d) => ({ value: String(d), label: t("rangeDays", { days: d }) }))} />
          </div>
        </div>
      }
    >
      <Tiles state={st} index={index} scene={scene.data} />
      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_22rem]">
        {scene.data ? (
          <SceneView scene={scene.data} view={view} onView={setView} />
        ) : scene.isError ? (
          <Card><ErrorState error={scene.error} onRetry={() => scene.refetch()} /></Card>
        ) : (
          <Card><Loading label={t("loading")} /></Card>
        )}
        <div className="grid content-start gap-4 md:grid-cols-2 2xl:grid-cols-1">
          <SourceCard scene={scene.data} />
          <DepthCard scene={scene.data} />
          <div className="md:col-span-2 2xl:col-span-1">
            <ThermalCard thermal={st.thermal} volcano={id} index={index} live={live} />
          </div>
        </div>
      </div>
      <Card className="mt-4 min-w-0">
        <CardHeader title={t("vLanesTitle")} description={t("vLanesDescription", { days })} />
        <div className="px-4 pb-3">
          <FusedLanes state={st} index={index} onIndex={(i) => { setPlaying(false); go(i); }} />
        </div>
      </Card>
    </TwinPage>
  );
}

/** Above the slider: events per bin, so the replay shows where things happened. */
function ActivityStrip({ state, index }: { state: VolcanoState; index: number }) {
  const max = Math.max(1, ...state.seismicity.total);
  const n = state.times.length;
  return (
    <svg aria-hidden viewBox={`0 0 ${Math.max(1, n)} 20`} preserveAspectRatio="none" className="block h-5 w-full rounded-sm bg-surface-2">
      {state.seismicity.total.map((c, i) => (c ? <rect key={i} x={i} y={20 - (c / max) * 20} width={1.02} height={(c / max) * 20} fill="var(--c-fg-muted)" opacity={0.6} /> : null))}
      <rect x={index} y={0} width={Math.max(0.6, n / 300)} height={20} fill="var(--c-accent)" />
    </svg>
  );
}

/** The last reading at or before a bin: the current bin is often still empty. */
export function latest(xs: (number | null)[], index: number): number | null {
  for (let i = Math.min(index, xs.length - 1); i >= 0; i--) if (xs[i] !== null && xs[i] !== undefined) return xs[i]!;
  return null;
}

function Tiles({ state, index, scene }: { state: VolcanoState; index: number; scene: Scene | undefined }) {
  const t = useTT();
  const level = state.alert.levels[index] ?? state.alert.current;
  const bins24 = state.step === "hour" ? 24 : 1;
  const events = state.seismicity.total.slice(Math.max(0, index - bins24 + 1), index + 1).reduce((a, b) => a + b, 0);
  const rsam = latest(state.rsam.stations[0]?.level ?? [], index);
  const rate = latest(state.deformation.radial_rate_mm_yr, index);
  const src = scene?.source ?? null;
  const dv = src ? src.dv_m3_per_yr : null;
  const na = (status: string) => (status === "ok" ? "—" : t("vTileHidden"));
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
      <StatTile label={t("vTileLevel")} icon={ShieldAlert} tone={level === "awas" ? "bad" : level === "siaga" || level === "waspada" ? "warn" : level ? "ok" : "neutral"} value={state.alert.status !== "ok" ? na(state.alert.status) : level ? levelText(t, level) : t("vLevelNone")} hint={state.alert.since && level === state.alert.current ? t("vTileLevelSince", { at: formatDateTime(state.alert.since, { dateStyle: "medium" }) }) : undefined} />
      <StatTile label={t("vTileEvents")} icon={Activity} value={state.seismicity.status === "ok" ? formatNumber(events) : na(state.seismicity.status)} hint={t("vTileEventsHint")} />
      <StatTile label={t("vTileB")} icon={Sigma} value={state.b_value.status !== "ok" ? na(state.b_value.status) : state.b_value.b !== null ? formatNumber(state.b_value.b, { maximumFractionDigits: 2 }) : "—"} hint={state.b_value.b === null && state.b_value.status === "ok" ? t("vTileBNone") : state.b_value.b_uncertainty !== null ? t("vTileBHint", { u: formatNumber(state.b_value.b_uncertainty, { maximumFractionDigits: 2 }), n: state.b_value.events }) : undefined} />
      <StatTile label={t("vTileRsam")} icon={Waves} value={state.rsam.status !== "ok" ? na(state.rsam.status) : rsam !== null ? formatNumber(rsam, { maximumFractionDigits: 0 }) : "—"} hint={state.rsam.stations[0] ? t("vTileRsamHint", { station: state.rsam.stations[0].station }) : undefined} />
      <StatTile label={t("vTileRadial")} icon={Gauge} tone={rate !== null && rate > 10 ? "warn" : "neutral"} value={state.deformation.status !== "ok" ? na(state.deformation.status) : rate !== null ? t("vMmYr", { v: formatNumber(rate, { maximumFractionDigits: 1 }) }) : "—"} hint={t("vTileRadialHint")} />
      <StatTile label={t("vTileSource")} icon={Mountain} value={src ? t("vKmBelow", { km: formatNumber(src.depth_km, { maximumFractionDigits: 1 }) }) : scene && scene.deformation.status !== "ok" ? na(scene.deformation.status) : "—"} hint={dv !== null ? t("vTileSourceHint", { v: sciText(dv, (n) => formatNumber(n, { maximumFractionDigits: 1 })) }) : t("vTileSourceNone")} />
    </div>
  );
}

function SourceCard({ scene }: { scene: Scene | undefined }) {
  const t = useTT();
  const src = scene?.source;
  return (
    <Card>
      <CardHeader title={t("vSourceTitle")} description={src ? src.title : undefined} />
      {!scene ? (
        <Loading label={t("loading")} />
      ) : !src ? (
        <p className="px-4 pb-4 text-sm text-fg-muted">{scene.deformation.status === "ok" ? t("vSourceNone") : t("vDeformationPart", { status: t("vPartForbidden") })}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 pb-4 text-sm">
          <dt className="text-fg-muted">{t("vSourceDepth")}</dt>
          <dd className="tabular-nums">{t("vKmPm", { v: formatNumber(src.depth_km, { maximumFractionDigits: 2 }), s: formatNumber(src.sigma_depth_m / 1000, { maximumFractionDigits: 2 }) })}</dd>
          <dt className="text-fg-muted">{t("vSourceOffset")}</dt>
          <dd className="tabular-nums">{t("vSourceEN", { e: formatNumber(src.e_m / 1000, { maximumFractionDigits: 2 }), n: formatNumber(src.n_m / 1000, { maximumFractionDigits: 2 }) })}</dd>
          <dt className="text-fg-muted">{t("vSourceDv")}</dt>
          <dd className="tabular-nums">{t("vM3Yr", { v: sciText(src.dv_m3_per_yr, (n) => formatNumber(n, { maximumFractionDigits: 2 })) })}</dd>
          <dt className="text-fg-muted">{t("vSourceFit")}</dt>
          <dd className="tabular-nums">{t("vSourceFitValue", { wrms: formatNumber(src.wrms_mm_yr, { maximumFractionDigits: 1 }), vr: formatNumber(src.variance_reduction * 100, { maximumFractionDigits: 0 }) })}</dd>
          <dt className="text-fg-muted">{t("vSourceWindow")}</dt>
          <dd>{formatDateTime(src.window.from, { dateStyle: "medium" })} – {formatDateTime(src.window.to, { dateStyle: "medium" })}</dd>
          <dt className="text-fg-muted">{t("vSourcePreferred")}</dt>
          <dd>{src.preferred ? t("vYes") : t("vNo")}</dd>
        </dl>
      )}
    </Card>
  );
}

/** How deep the hypocentres are: counts per kilometre of elevation, shallow at the top. */
function DepthCard({ scene }: { scene: Scene | undefined }) {
  const t = useTT();
  const rows = useMemo(() => {
    if (!scene) return [];
    const by = new Map<number, number>();
    for (const h of scene.hypocentres.rows) {
      const km = Math.floor(h.elevation_m / 1000);
      by.set(km, (by.get(km) ?? 0) + 1);
    }
    return [...by.entries()].sort((a, b) => b[0] - a[0]);
  }, [scene]);
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <Card>
      <CardHeader title={t("vDepthTitle")} description={scene ? t("vDepthDescription", { n: scene.hypocentres.total }) : undefined} />
      {!scene ? (
        <Loading label={t("loading")} />
      ) : scene.hypocentres.status !== "ok" ? (
        <p className="px-4 pb-4 text-sm text-fg-muted">{t("vHypoPart", { status: t("vPartForbidden") })}</p>
      ) : rows.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-fg-muted">{t("vDepthNone")}</p>
      ) : (
        <ul className="flex flex-col gap-1 px-4 pb-4">
          {rows.map(([km, c]) => (
            <li key={km} className="grid grid-cols-[6.5rem_minmax(0,1fr)_2.5rem] items-center gap-2 text-xs">
              <span className="tabular-nums text-fg-muted">{t("vDepthBand", { from: formatNumber(km), to: formatNumber(km + 1) })}</span>
              <span className="h-2.5 rounded-sm bg-surface-2">
                <span className="block h-full rounded-sm bg-accent" style={{ width: `${(c / max) * 100}%` }} />
              </span>
              <span className="text-end tabular-nums">{formatNumber(c)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
