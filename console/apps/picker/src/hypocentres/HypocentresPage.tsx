/**
 * Hypocentres: the epicentre map beside two depth sections, over depth through time, sized to fill the page. A table
 * in the pane under them names the same events for keyboard and screen-reader users.
 */
import clsx from "clsx";
import { lazy, Suspense, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { formatNumber, useLocale, useT } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { ChartPanel, ChartStack, EmptyState, ErrorState, FillHeight, Loading, SegmentedControl, Table, Td, Th, useLargeScreen, Workspace, type StackedChart } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import {
  median,
  ORIGIN_VIEWS,
  originKind,
  originModel,
  originView,
  pairOrigins,
  preferenceOf,
  selectOrigins,
  summitOf,
  typeInfo,
  useEventStream,
  useEventTypes,
  useHypocenters,
  useStationPositions,
  useVolcanoes,
  type Hypocenter,
  type OriginView,
} from "../api";
import { FiringAlertsBanner } from "../alerts/FiringAlertsBanner";
import { depthRange, toKm } from "./geometry";
import { CatalogueSwitcher } from "../catalogues/CatalogueSwitcher";
import { volcanoesOf } from "../catalogues/current";
import { useCurrentCatalogue } from "../catalogues/useCurrentCatalogue";
import { pickerMessages } from "../messages";
import { labelColor } from "../shared/labelColor";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import type { Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { formatMagnitude, localTime } from "../shared/util";
import { DepthTime } from "./DepthTime";
import { EpicentreMap } from "./EpicentreMap";
import { RelocatePanel, type SelectMode } from "./relocate/RelocatePanel";
import type { Pt } from "./relocate/selection";
import { Section } from "./DepthSection";
import { Placed } from "./marks";
import { CompareLegend, CompareTable, MethodsInView } from "./OriginViews";
import { VelocityBadge, VelocityCard, VelocityProfile } from "./VelocityProfile";
import { velocityModel } from "./velocity";
import type { ColourBy, Hypocentres3DProps } from "./three/Hypocentres3D";

/** Brings three.js, so it loads only when it is opened. */
const Hypocentres3D = lazy(() => import("./three/Hypocentres3D").catch(() => ({ default: NotLoaded })));

/** In place of the 3D view when its code cannot be fetched; the rest of the page keeps working. */
function NotLoaded(_: Hypocentres3DProps) {
  const t = useT(pickerMessages);
  return <p role="alert" className="text-sm text-fg-muted">{t("failed3d")}</p>;
}

const RANGES: Preset[] = [
  { id: "24h", days: 1, label: "range24h" },
  { id: "7d", days: 7, label: "range7d" },
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
  { id: "365d", days: 365, label: "range365d" },
];
/** Two years: every located event is drawn (the service returns at most 50 000). */
const MAX_DAYS = 731;
/** A panel's title bar, bottom padding and border, around its chart. */
const PANEL_BAR = 37;
/** The velocity model's least width beside the sections, and the page width from which it stands there. */
const VELOCITY_WIDTH = 260;
const VELOCITY_BESIDE = 1000;
/** The least height of the map and sections; past that the page's chart area scrolls. */
const TOP_MIN = 400;

export function HypocentresPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const stationsQ = useStationPositions();
  const current = useCurrentCatalogue();
  const catalogue = current.id;
  const covered = volcanoesOf(volcanoes.data, current.catalogue);
  const { volcano, missing } = useChosenVolcano(covered);
  const typeFilter = (params.get("type") ?? "").split(",").filter(Boolean);
  const zone = volcano?.timezone ?? "UTC";
  const { range, setPreset, setCustom } = useDateRange({ presets: RANGES, defaultId: "30d", maxDays: MAX_DAYS, tz: zone });
  const { start, end } = range;
  const view = originView(params.get("origin"));
  const q = useHypocenters(volcano ? { volcano: volcano.id, catalogue, start, end, types: typeFilter, all: view !== "preferred" } : null);
  useEventStream(volcano?.id ?? null, undefined, catalogue);
  const [hover, setHover] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState<SelectMode>("lasso");
  const [polygon, setPolygon] = useState<Pt[]>([]);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const large = useLargeScreen();
  const [row, rowWidth] = useRowWidth();
  const relocating = params.get("relocate") === "1";
  // Relocation chooses its events on the map, so opening it leaves the 3D view.
  const in3d = params.get("show") === "3d" && !relocating;
  const colour = (["type", "depth", "time"] as const).find((c) => c === params.get("colour")) ?? "type";

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  // Kept while the data are the same, so pointing at an event does not place them all again.
  const summit = useMemo(() => summitOf(volcano, stationsQ.data ?? []), [volcano, stationsQ.data]);
  const tz = volcano?.timezone ?? "UTC";
  const preference = preferenceOf(volcano);
  const { placed, links, pairs } = useMemo(() => {
    const rows = q.data ?? [];
    if (!summit) return { placed: [] as Placed[], links: [] as [Placed, Placed][], pairs: [] as [Placed, Placed | null][] };
    const place = (h: Hypocenter): Placed => {
      const k = toKm(h, summit);
      const info = typeInfo(types.data, h.type, locale);
      const kind = originKind(h);
      const model = originModel(h);
      const computed = h.created_at ? localTime(h.created_at, tz).slice(0, 16) : "";
      const desc = h.method
        ? [t(`kind_${kind}`), h.method, model && t("modelNamed", { model }), computed && t(kind === "relocated" ? "relocatedAt" : "computedAt", { time: computed })].filter(Boolean).join(" · ")
        : "";
      return { ...h, key: `${h.id}:${h.method}`, x: k.x, y: k.y, t: Date.parse(h.time), color: info.color, name: info.name, kind, desc };
    };
    const byTime = (a: Placed, b: Placed) => a.t - b.t; // newest drawn last, on top
    if (view !== "compare") return { placed: selectOrigins(rows, view, preference).map(place).sort(byTime), links: [], pairs: [] };
    const pairs = pairOrigins(rows, preference)
      .map((p): [Placed, Placed | null] => [place(p.absolute), p.relocated ? place(p.relocated) : null])
      .sort((a, b) => byTime(a[0], b[0]));
    return {
      placed: pairs.flatMap(([a, r]) => (r ? [a, r] : [a])),
      links: pairs.filter((p): p is [Placed, Placed] => p[1] !== null),
      pairs,
    };
  }, [q.data, summit, types.data, locale, view, preference, tz]); // `t` is new at every render; `locale` stands for it
  const stationKm = useMemo(() => (summit ? (stationsQ.data ?? []).map((s) => ({ ...s, ...toKm(s, summit) })) : []), [stationsQ.data, summit?.latitude, summit?.longitude]);
  const presentTypes = useMemo(() => [...new Set((q.data ?? []).map((h) => h.type))], [q.data]);

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} reason={(name) => t("notCovered", { catalogue: current.catalogue?.display_name || catalogue, volcano: name })} headingLevel={1} action={<CatalogueSwitcher current={current} />} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const summitKm = (summit?.elevation_m ?? 0) / 1000;
  const [dTop, dBottom] = depthRange(placed.map((p) => p.depth_km), summitKm);
  // One horizontal extent for the map and both sections, so a kilometre is the same length everywhere.
  const span = Math.max(
    4,
    ...placed.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)) * 2 + 1),
    ...stationKm.map((s) => Math.max(Math.abs(s.x), Math.abs(s.y)) * 2 + 1),
  );
  const half = span / 2;
  const compare = view === "compare";
  const shown = compare ? pairs.map(([a]) => a) : placed;
  const depths = shown.map((p) => p.depth_km);
  const deepest = depths.length ? Math.max(...depths) : null;
  const med = median(depths);
  const latest = shown.length ? shown[shown.length - 1]! : null;
  const km1 = (n: number, signed = false) => t("km", { n: `${signed && n > 0 ? "+" : ""}${formatNumber(n, { maximumFractionDigits: 1 })}` });
  const shift = median(links.map(([a, r]) => Math.hypot(r.x - a.x, r.y - a.y)));
  const depthChange = median(links.map(([a, r]) => r.depth_km - a.depth_km));
  const noRelocated = q.isSuccess && (q.data ?? []).length > 0 && (view === "relocated" ? placed.length === 0 : compare && links.length === 0);
  const vm = velocityModel(volcano, t("uniformModel"));
  const axes = { east: t("axisEast"), north: t("axisNorth"), depth: t("axisDepth"), distance: t("axisDistance"), summit: t("summit"), km: (n: string) => t("km", { n }) };
  const common = { placed, links, compare, hover, setHover, open: (id: string) => navigate(`../events/${id}`), tz, start, end, axes };
  const located = (q.data ?? []).length > 0;
  const empty = !q.isSuccess ? null
    : !located ? (["noHypocentres", "noHypocentresBody"] as const)
    : stationsQ.isSuccess && !summit ? (["noSummit", "noSummitBody"] as const)
    : noRelocated ? (["noRelocated", "noRelocatedBody"] as const)
    : null;

  const drawn = summit && placed.length > 0 && !noRelocated;
  const sections = (["x", "y"] as const).map((axis): Omit<StackedChart, "render"> & { axis: "x" | "y" } => ({ axis, id: axis, title: t(axis === "x" ? "sectionWE" : "sectionSN"), minHeight: 150, fallback: 274 }));
  const sectionCharts = (maxWidth?: number): StackedChart[] =>
    sections.map(({ axis, ...chart }) => ({
      ...chart,
      render: (h) => (
        <Section
          {...common}
          axis={axis}
          half={half}
          depth={[dTop, dBottom]}
          summitKm={summitKm}
          stations={stationKm}
          ends={axis === "x" ? [t("west"), t("east")] : [t("south"), t("north")]}
          label={t(axis === "x" ? "sectionWELabel" : "sectionSNLabel")}
          height={h}
          maxWidth={maxWidth}
        />
      ),
    }));
  const map: StackedChart = {
    id: "map",
    title: t("epicentres"),
    fallback: 720,
    render: (h) => <EpicentreMap {...common} height={h} half={half} stations={stationKm} label={t("epicentresLabel", { count: shown.length })} lasso={relocating && selectMode === "lasso" ? { polygon, onDraw: setPolygon } : undefined} />,
  };
  const time: StackedChart = {
    id: "time",
    title: t("depthTime"),
    minHeight: 150,
    fallback: 234,
    render: (h) => <DepthTime {...common} depth={[dTop, dBottom]} summitKm={summitKm} label={t("depthTimeLabel")} height={h} />,
  };
  const velocity: StackedChart | null = vm && {
    id: "velocity",
    title: t("velocityModel"),
    actions: <VelocityBadge model={vm} />,
    minHeight: 150,
    fallback: 268,
    render: (h) => <VelocityProfile model={vm} maxDepthKm={volcano.location?.max_depth_km} summitKm={summitKm} height={h} />,
  };
  const space: StackedChart = {
    id: "space",
    title: t("view3dTitle"),
    minHeight: 360,
    render: (h) => (
      <Suspense fallback={<Loading label={t("loading3d")} />}>
        <Hypocentres3D
          volcano={volcano.id}
          placed={placed}
          links={links}
          compare={compare}
          stations={stationKm}
          summit={summit!}
          half={half}
          depth={[dTop, dBottom]}
          start={start}
          end={end}
          tz={tz}
          hover={hover}
          setHover={setHover}
          selected={params.get("event")}
          setSelected={(id) => set({ event: id ?? "" })}
          colour={colour}
          setColour={(c: ColourBy) => set({ colour: c === "type" ? "" : c })}
          onLeave={() => set({ show: "" })}
          height={h}
          label={t("view3dImage", { count: shown.length })}
        />
      </Suspense>
    ),
  };
  const panel = (chart: StackedChart, className?: string, style?: CSSProperties) => (
    <ChartPanel chart={chart} enlarged={enlarged === chart.id} onEnlarge={() => setEnlarged(enlarged === chart.id ? null : chart.id)} className={className} style={style} />
  );
  const single = [map, ...sectionCharts(), time, velocity].find((c) => c?.id === enlarged);

  // The map and the sections are as wide as the row is high; the velocity model, which shares their depth, takes the rest.
  const beside = large && !!velocity && rowWidth >= VELOCITY_BESIDE;
  const squareWidth = (h: number) => `min(${beside ? `calc((100% - ${VELOCITY_WIDTH}px) / 2)` : "50%"}, calc(${h - PANEL_BAR}px + 2 * min(1rem, var(--d-pad)) + 1px))`;

  const eventsTable = (
    <>
      <p className="pb-2 text-xs text-fg-muted">{t("locatedEventsDescription")}</p>
      <Table label={t("locatedEvents")}>
        <thead>
          <tr>
            <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
            <Th>{t("colType")}</Th>
            <Th align="right">{t("latitude")}</Th>
            <Th align="right">{t("longitude")}</Th>
            <Th align="right">{t("depthKm")}</Th>
            <Th align="right">{t("magnitude")}</Th>
            <Th align="right">{t("rms")}</Th>
            <Th>{t("colOrigin")}</Th>
          </tr>
        </thead>
        <tbody>
          {[...placed].reverse().slice(0, 200).map((p) => (
            <tr key={p.key} className={clsx(hover === p.id && "bg-accent-soft")} onMouseEnter={() => setHover(p.id)} onMouseLeave={() => setHover(null)}>
              <Td>
                <Link className="font-mono text-sm tabular-nums text-link hover:underline" to={`../events/${p.id}`}>{localTime(p.t, tz)}</Link>
              </Td>
              <Td>
                <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: p.color }} />{p.type}</span>
              </Td>
              <Td align="right"><span className="font-mono tabular-nums">{p.latitude.toFixed(4)}</span></Td>
              <Td align="right"><span className="font-mono tabular-nums">{p.longitude.toFixed(4)}</span></Td>
              <Td align="right"><span className="font-mono tabular-nums">
                {p.depth_km.toFixed(2)}
                {p.depth_uncertainty_km !== null && <span className="text-fg-muted"> ±{p.depth_uncertainty_km.toFixed(2)}</span>}
              </span></Td>
              <Td align="right"><span className="tabular-nums">{formatMagnitude(p.magnitude)}</span></Td>
              <Td align="right"><span className="tabular-nums">{p.rms_s === null ? "–" : `${p.rms_s.toFixed(3)} s`}</span></Td>
              <Td><span className="text-xs text-fg-muted" title={p.desc || undefined}>{p.method ? `${t(`kind_${p.kind}`)} · ${originModel(p) || p.method}` : "–"}</span></Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );

  return (
    <Workspace
      title={t("hypocentresTitle")}
      controls={
        <>
          <CatalogueSwitcher current={current} />
          <DateRangePicker bare range={range} presets={RANGES} maxDays={MAX_DAYS} tz={zone} onPreset={setPreset} onCustom={setCustom} />
          <SegmentedControl<OriginView>
            label={t("originViewLabel")}
            value={view}
            options={ORIGIN_VIEWS.map((v) => ({ value: v, label: t(`view_${v}`) }))}
            onChange={(v) => set({ origin: v === "preferred" ? "" : v })}
          />
          <SegmentedControl<"2d" | "3d">
            label={t("showAs")}
            value={in3d ? "3d" : "2d"}
            options={[{ value: "2d", label: t("show2d") }, { value: "3d", label: t("show3d") }]}
            onChange={(v) => set(v === "3d" ? { show: "3d", relocate: "", run: "" } : { show: "", event: "" })}
          />
        </>
      }
      side={
        summit
          ? {
              label: t("rlTitle"),
              open: relocating,
              onOpenChange: (open) => set({ relocate: open ? "1" : "", run: "", ...(open && { show: "", event: "" }) }),
              children: relocating && (
                <RelocatePanel
                  volcano={volcano}
                  catalogue={catalogue}
                  marks={placed}
                  start={start}
                  end={end}
                  tz={tz}
                  summit={summit}
                  mode={selectMode}
                  setMode={setSelectMode}
                  polygon={polygon}
                  setPolygon={setPolygon}
                  runId={params.get("run")}
                  setRunId={(id) => set({ run: id ?? "" })}
                />
              ),
            }
          : undefined
      }
      bottom={
        compare && pairs.length > 0 && !noRelocated
          ? { label: t("compareTable"), children: <CompareTable pairs={pairs} tz={tz} hover={hover} setHover={setHover} />, defaultOpen: false, storageKey: "picker.hypocentres.table" }
          : !compare && placed.length > 0
            ? { label: t("locatedEvents"), children: eventsTable, defaultOpen: false, storageKey: "picker.hypocentres.table" }
            : undefined
      }
    >
      <div className="empty:hidden lg:p-2"><FiringAlertsBanner volcano={volcano.id} href="../alerts" /></div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-[var(--d-gap-l)] gap-y-1.5 text-xs lg:border-b lg:border-line lg:bg-surface lg:px-[min(1rem,var(--d-pad))] lg:py-1.5">
        <div role="group" aria-label={t("eventType")} className="flex flex-wrap gap-1.5">
          {[...new Set([...presentTypes, ...typeFilter])].map((code) => {
            const on = typeFilter.includes(code);
            const info = typeInfo(types.data, code, locale);
            return (
              <button
                key={code}
                type="button"
                aria-pressed={on}
                title={info.name}
                onClick={() => set({ type: (on ? typeFilter.filter((x) => x !== code) : [...typeFilter, code]).join(",") })}
                className={clsx("inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold", on ? "border-transparent" : "border-line bg-surface text-fg hover:bg-surface-2")}
                style={on ? { backgroundColor: info.color, color: labelColor(info.color) } : undefined}
              >
                {!on && <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: info.color }} />}
                {code}
              </button>
            );
          })}
          {typeFilter.length > 0 && (
            <button type="button" className="h-7 rounded-full px-2.5 text-xs font-semibold text-accent hover:underline" onClick={() => set({ type: "" })}>
              {t("allTypes")}
            </button>
          )}
        </div>
        <dl className="flex flex-wrap items-baseline gap-x-[var(--d-gap-l)] gap-y-1">
          <Stat label={t("located")} value={formatNumber(shown.length)} />
          {compare ? (
            <>
              <Stat label={t("relocatedCount")} value={t("relocatedOf", { n: formatNumber(links.length), total: formatNumber(pairs.length) })} />
              <Stat label={t("medianShift")} value={shift === null ? "–" : km1(shift)} />
              <Stat label={t("medianDepthChange")} value={depthChange === null ? "–" : km1(depthChange, true)} />
            </>
          ) : (
            <>
              <Stat label={t("medianDepth")} value={med === null ? "–" : km1(med)} />
              <Stat label={t("deepest")} value={deepest === null ? "–" : km1(deepest)} />
              <Stat label={t("latestLocated")} value={latest ? localTime(latest.t, tz).slice(5, 16) : "–"} hint={latest ? `${latest.type} · ${km1(latest.depth_km)}` : undefined} />
            </>
          )}
        </dl>
        {compare ? <CompareLegend /> : <span className="text-fg-muted"><MethodsInView placed={placed} /></span>}
      </div>

      {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {q.isPending && <Loading label={t("loading")} />}
      {q.isSuccess && !drawn && (
        <div className="grid gap-[var(--d-gap)] lg:p-[min(1rem,var(--d-pad))]">
          {empty && <EmptyState headingLevel={2} title={t(empty[0])} description={t(empty[1])} />}
          {vm && <VelocityCard model={vm} maxDepthKm={volcano.location?.max_depth_km} summitKm={summitKm} />}
        </div>
      )}

      {drawn && in3d && <ChartPanel chart={space} className="lg:min-h-0 lg:flex-1" />}
      {drawn && !in3d && single && panel(single, "lg:min-h-0 lg:flex-1")}
      {drawn && !in3d && !single && (
        <div ref={row} className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:min-h-0 lg:flex-1 lg:gap-0 lg:overflow-y-auto">
          <div className="flex flex-col lg:shrink-0 lg:grow-[3] lg:basis-0">
            <FillHeight min={TOP_MIN} fallback={TOP_MIN}>
              {(h) => (
                <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:flex-row lg:gap-0" style={large ? { height: h } : undefined}>
                  {panel(map, "lg:shrink-0 lg:border-e", large ? { width: squareWidth(h) } : undefined)}
                  <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1" style={beside ? { flex: "none", width: squareWidth(h) } : undefined}>
                    <ChartStack charts={sectionCharts(large ? h - PANEL_BAR : undefined)} enlarged={null} onEnlarge={setEnlarged} />
                  </div>
                  {beside && panel(velocity, "min-w-0 flex-1 border-s")}
                </div>
              )}
            </FillHeight>
          </div>
          <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:shrink-0 lg:grow lg:basis-0 lg:flex-row lg:gap-0">
            {panel(time, "lg:min-w-0 lg:flex-1")}
            {velocity && !beside && panel(velocity, "lg:w-[24rem] lg:shrink-0 lg:border-s")}
          </div>
        </div>
      )}
    </Workspace>
  );
}

/** The width of a row that is drawn only once there are events, so it is measured when it appears. */
function useRowWidth() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums text-fg">{value}</dd>
      {hint && <dd className="text-fg-muted">{hint}</dd>}
    </div>
  );
}
