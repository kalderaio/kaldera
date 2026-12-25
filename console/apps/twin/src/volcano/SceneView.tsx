import { useMemo, useState } from "react";
import { RotateCcw, RotateCw } from "lucide-react";
import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import { Card, CardHeader, IconButton, SegmentedControl, Select, Toggle } from "@openkaldera/ui";
import type { Scene } from "./api";
import { DEPTH_RAMP, depthRange, groundOf } from "./geometry";
import { ALL_LAYERS, SECTIONS, type Layers, type SceneView as ViewKind } from "./layers";
import { PlanView } from "./PlanView";
import { Scene3D } from "./Scene3D";
import { SectionView } from "./SectionView";
import { partText } from "./words";
import { useTT } from "../shared/condition";

/** The scene in one of three drawings, with the layers to show and a legend that says what each mark is. */
export function SceneView({ scene, view, onView }: { scene: Scene; view: ViewKind; onView: (v: ViewKind) => void }) {
  const t = useTT();
  const [layers, setLayers] = useState<Layers>(ALL_LAYERS);
  const [azimuth, setAzimuth] = useState(20);
  const [tilt, setTilt] = useState(28);
  const [section, setSection] = useState(0);
  const ground = useMemo(() => groundOf(scene), [scene]);
  const depth = depthRange(scene);
  const sec = SECTIONS[section]!;
  const toggle = (k: keyof Layers) => setLayers((l) => ({ ...l, [k]: !l[k] }));
  const hiddenHypos = scene.hypocentres.total - scene.hypocentres.rows.length;
  const days = Math.max(1, Math.round((Date.parse(scene.hypocentre_window.to) - Date.parse(scene.hypocentre_window.from)) / 86_400_000));

  return (
    <Card className="min-w-0">
      <CardHeader
        title={t("vSceneTitle")}
        description={scene.live ? t("vSceneLive", { days }) : t("vSceneAt", { at: formatDateTime(scene.at, { dateStyle: "medium", timeStyle: "short" }), days })}
        actions={<SegmentedControl label={t("vViewLabel")} value={view} onChange={onView} options={[{ value: "3d", label: t("vView3d") }, { value: "section", label: t("vViewSection") }, { value: "plan", label: t("vViewPlan") }]} />}
      />
      <div role="group" aria-label={t("vLayersLabel")} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <Toggle checked={layers.hypocentres} onChange={() => toggle("hypocentres")} disabled={scene.hypocentres.status !== "ok"}>{t("vLayerHypocentres")}</Toggle>
        <Toggle checked={layers.observed} onChange={() => toggle("observed")} disabled={scene.deformation.status !== "ok"}>{t("vLayerObserved")}</Toggle>
        <Toggle checked={layers.modelled} onChange={() => toggle("modelled")} disabled={!scene.source}>{t("vLayerModelled")}</Toggle>
        <Toggle checked={layers.source} onChange={() => toggle("source")} disabled={!scene.source}>{t("vLayerSource")}</Toggle>
        {view === "3d" && (
          <span className="ms-auto flex items-center gap-1">
            <IconButton size="sm" variant="ghost" icon={RotateCcw} label={t("vRotateLeft")} onClick={() => setAzimuth((a) => (a + 345) % 360)} />
            <IconButton size="sm" variant="ghost" icon={RotateCw} label={t("vRotateRight")} onClick={() => setAzimuth((a) => (a + 15) % 360)} />
            <Select aria-label={t("vTilt")} value={String(tilt)} onChange={(e) => setTilt(Number(e.target.value))} options={[15, 28, 45, 65].map((v) => ({ value: String(v), label: t("vTiltDeg", { deg: v }) }))} />
          </span>
        )}
        {view === "section" && (
          <span className="ms-auto">
            <Select aria-label={t("vSectionLine")} value={String(section)} onChange={(e) => setSection(Number(e.target.value))} options={SECTIONS.map((s, i) => ({ value: String(i), label: t("vSectionFromTo", { from: s.from, to: s.to }) }))} />
          </span>
        )}
      </div>
      <div className="p-2 sm:p-3">
        {view === "3d" && <Scene3D scene={scene} layers={layers} azimuth={azimuth} tilt={tilt} onRotate={setAzimuth} />}
        {view === "section" && <SectionView scene={scene} layers={layers} azimuth={sec.azimuth} swathKm={3} ends={sec} />}
        {view === "plan" && (
          <div className="mx-auto max-w-[44rem]">
            <PlanView
              ground={ground}
              radius={ground.radius}
              stations={scene.stations.map((s) => ({ code: s.code, e: s.e_m, n: s.n_m, observed: s.observed, modelled: s.modelled }))}
              hypocentres={layers.hypocentres ? scene.hypocentres.rows.map((h) => ({ id: h.id, e: h.e_m, n: h.n_m, elevation: h.elevation_m })) : []}
              depth={depth}
              source={scene.source ? { e: scene.source.e_m, n: scene.source.n_m, dv: scene.source.dv_m3_per_yr } : null}
              show={layers}
              label={t("vPlanLabel", { stations: scene.stations.length })}
              summitName={scene.volcano.display_name}
            />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line px-4 py-3 text-xs text-fg-muted">
        <Swatch kind="observed" label={t("vLegendObserved")} />
        <Swatch kind="modelled" label={scene.source ? t("vLegendModelled", { title: scene.source.title }) : t("vLegendModelledNone")} />
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-flex overflow-hidden rounded-sm">
            {DEPTH_RAMP.map((c) => <span key={c} className="inline-block h-2.5 w-2.5" style={{ background: c }} />)}
          </span>
          {t("vLegendDepth", { top: formatNumber(depth.top / 1000, { maximumFractionDigits: 1 }), bottom: formatNumber(depth.bottom / 1000) })}
        </span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-2.5 rounded-full border border-bad bg-bad/30" />{t("vLegendSource")}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-2.5 rounded-full border border-warn bg-warn/20" />{t("vLegendCrater")}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block h-2.5 w-2.5 bg-teal [clip-path:polygon(50%_0,100%_100%,0_100%)]" />{t("vLegendStation")}</span>
      </div>
      <div className="flex flex-col gap-1 border-t border-line px-4 py-2.5 text-xs text-fg-muted">
        <span>{ground.source === "dem" ? t("vGroundDem") : t("vGroundStations")}</span>
        {scene.hypocentres.status !== "ok" && <span>{t("vHypoPart", { status: partText(t, scene.hypocentres.status) })}</span>}
        {scene.deformation.status !== "ok" && <span>{t("vDeformationPart", { status: partText(t, scene.deformation.status) })}</span>}
        {hiddenHypos > 0 && <span>{t("vHypoCapped", { shown: scene.hypocentres.rows.length, total: scene.hypocentres.total })}</span>}
        {scene.hidden_stations > 0 && <span>{t("vStationsHidden", { count: scene.hidden_stations })}</span>}
        <span className="flex flex-wrap gap-1.5">
          {scene.layers.map((l) => (
            <span key={l.id} className="rounded-full border border-dashed border-line px-2 py-0.5">{t("vLayerLater", { layer: layerName(t, l.id) })}</span>
          ))}
        </span>
      </div>
    </Card>
  );
}

function layerName(t: ReturnType<typeof useTT>, id: string): string {
  if (id === "dome") return t("vLayerDome");
  if (id === "lahar_paths") return t("vLayerLahar");
  if (id === "ash_fall") return t("vLayerAsh");
  return id;
}

export function Swatch({ kind, label }: { kind: "observed" | "modelled"; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg aria-hidden width={26} height={10} viewBox="0 0 26 10">
        <line x1={1} y1={5} x2={19} y2={5} stroke={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} strokeWidth={2.2} strokeDasharray={kind === "modelled" ? "4 2" : undefined} />
        <path d="M18 1L25 5L18 9z" fill={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} />
      </svg>
      {label}
    </span>
  );
}
