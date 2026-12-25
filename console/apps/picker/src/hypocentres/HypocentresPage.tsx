/**
 * Hypocentres: epicentre map, two depth sections and depth through time. A table names the same
 * events for keyboard and screen-reader users.
 */
import clsx from "clsx";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { formatNumber, useLocale, useT } from "@kalderaio/app-sdk";
import { Button, Card, CardHeader, EmptyState, ErrorState, Loading, PageHeader, SegmentedControl, Table, Td, Th } from "@kalderaio/ui";
import { zoneLabel } from "@kalderaio/wavecharts";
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
import { VelocityProfile } from "./VelocityProfile";
import { velocityModel } from "./velocity";

const RANGES: Preset[] = [
  { id: "24h", days: 1, label: "range24h" },
  { id: "7d", days: 7, label: "range7d" },
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
  { id: "365d", days: 365, label: "range365d" },
];
/** Two years: every located event is drawn (the service returns at most 50 000). */
const MAX_DAYS = 731;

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
  const volcano = covered.find((x) => x.id === params.get("volcano")) ?? covered[0] ?? null;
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
  const relocating = params.get("relocate") === "1";

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const stations = stationsQ.data ?? [];
  const summit = summitOf(volcano, stations);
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
  }, [q.data, summit, types.data, locale, view, preference, tz, t]);
  const presentTypes = useMemo(() => [...new Set((q.data ?? []).map((h) => h.type))], [q.data]);

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const summitKm = (summit?.elevation_m ?? 0) / 1000;
  const [dTop, dBottom] = depthRange(placed.map((p) => p.depth_km), summitKm);
  const stationKm = summit ? stations.map((s) => ({ ...s, ...toKm(s, summit) })) : [];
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
  const velocity = vm && <VelocityProfile model={vm} maxDepthKm={volcano.location?.max_depth_km} summitKm={summitKm} />;
  const located = (q.data ?? []).length > 0;
  const empty = !q.isSuccess ? null
    : !located ? (["noHypocentres", "noHypocentresBody"] as const)
    : stationsQ.isSuccess && !summit ? (["noSummit", "noSummitBody"] as const)
    : noRelocated ? (["noRelocated", "noRelocatedBody"] as const)
    : null;

  return (
    <>
      <PageHeader title={t("hypocentresTitle")} description={t("hypocentresDescription", { zone: zoneLabel(tz) })} actions={<CatalogueSwitcher current={current} />} />
      <div className="mb-[var(--d-gap)] empty:hidden"><FiringAlertsBanner volcano={volcano.id} href="../alerts" /></div>

      <div className="mb-[var(--d-gap)] flex flex-wrap items-end gap-[var(--d-gap-s)]">
        <DateRangePicker range={range} presets={RANGES} maxDays={MAX_DAYS} tz={zone} onPreset={setPreset} onCustom={setCustom} />
        <SegmentedControl<OriginView>
          label={t("originViewLabel")}
          value={view}
          options={ORIGIN_VIEWS.map((v) => ({ value: v, label: t(`view_${v}`) }))}
          onChange={(v) => set({ origin: v === "preferred" ? "" : v })}
        />
        <Button size="sm" variant={relocating ? "primary" : "secondary"} aria-pressed={relocating} onClick={() => set({ relocate: relocating ? "" : "1", run: "" })}>
          {t("rlTitle")}
        </Button>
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
      </div>
      <div className="-mt-2 mb-[var(--d-gap)] flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-2 text-xs text-fg-muted">
        <span>{t(`viewHint_${view}`)}</span>
        {!compare && <MethodsInView placed={placed} />}
      </div>

      {/* The figures that matter at a glance. */}
      <div className="mb-[var(--d-gap)] grid grid-cols-2 gap-[var(--d-gap-s)] md:grid-cols-4">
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
      </div>

      {relocating && summit && (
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
      )}

      {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {!q.isError && (!summit || placed.length === 0 || noRelocated) && (
        <div className="grid gap-[var(--d-gap)]">
          {empty && (
            <Card>
              <EmptyState headingLevel={2} title={t(empty[0])} description={t(empty[1])} />
            </Card>
          )}
          {vm && <VelocityProfile model={vm} maxDepthKm={volcano.location?.max_depth_km} summitKm={summitKm} wide />}
        </div>
      )}

      {summit && placed.length > 0 && !noRelocated && (
        <>
          {compare && <CompareLegend />}
          <div className="grid gap-[var(--d-gap)] xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Card className="xl:row-span-2">
              <CardHeader title={t("epicentres")} description={t("epicentresDescription")} />
              <EpicentreMap {...common} half={half} stations={stationKm} label={t("epicentresLabel", { count: shown.length })} lasso={relocating && selectMode === "lasso" ? { polygon, onDraw: setPolygon } : undefined} />
            </Card>
            <Card>
              <CardHeader title={t("sectionWE")} description={t("sectionDescription")} />
              <Section {...common} axis="x" half={half} depth={[dTop, dBottom]} summitKm={summitKm} stations={stationKm} ends={[t("west"), t("east")]} label={t("sectionWELabel")} />
            </Card>
            <Card>
              <CardHeader title={t("sectionSN")} description={t("sectionDescription")} />
              <Section {...common} axis="y" half={half} depth={[dTop, dBottom]} summitKm={summitKm} stations={stationKm} ends={[t("south"), t("north")]} label={t("sectionSNLabel")} />
            </Card>
            <div className={clsx("grid items-start gap-[var(--d-gap)] xl:col-span-2", velocity && "lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]")}>
              <Card>
                <CardHeader title={t("depthTime")} description={t("depthTimeDescription", { zone: zoneLabel(tz) })} />
                <DepthTime {...common} depth={[dTop, dBottom]} summitKm={summitKm} label={t("depthTimeLabel")} />
              </Card>
              {velocity}
            </div>
          </div>
        </>
      )}

      {compare && pairs.length > 0 && !noRelocated && <CompareTable pairs={pairs} tz={tz} hover={hover} setHover={setHover} />}
      {!compare && placed.length > 0 && (
        <Card className="mt-[var(--d-gap)]">
          <CardHeader title={t("locatedEvents")} description={t("locatedEventsDescription")} />
          <div className="max-h-[420px] overflow-y-auto">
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
          </div>
        </Card>
      )}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] shadow-card">
      <div className="type-eyebrow">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-fg">{value}</div>
      {hint && <div className="truncate text-xs text-fg-muted">{hint}</div>}
    </div>
  );
}
