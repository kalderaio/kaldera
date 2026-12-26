import { displayZone, zoneLabel } from "@openkaldera/app-sdk";
/**
 * How has each station moved? North, east and up on one time axis for up to four stations, with the fitted
 * trajectory, outliers and every event; the velocity over the window beside it. All processing (reference frame,
 * trend and offset removal, outlier flags, fits) is the service's; the page chooses and draws.
 */
import { useMemo, useRef, useState } from "react";
import { Flag } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useEvents, useSolutionsMany, useVelocities } from "../api/client";
import { REMOVABLE, type DeformationEvent, type Removable, type Solutions, type Velocity } from "../api/schemas";
import { EventDialog } from "../events/EventDialog";
import { day, dayTime, MAX_COMPARE, pm, plain, signed, STATION_COLORS } from "../shared/format";
import { DfmWorkspace, ExportMenu, RangeControl, ReferenceControl, StationPicker, useDfmPermissions, useDT } from "../shared/frame";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { TimePanels, type Panel, type TimeMark } from "../shared/TimePanels";
import { useDfmNetwork } from "../shared/useNetwork";
import { useWorkspace } from "../shared/useWorkspace";

const SHOW = ["sigma", "outliers", "fit"] as const;
type Show = (typeof SHOW)[number];

/** Colours follow stations, not their position in the list: a station keeps its colour while others come and go. */
function useStableColors(selected: string[]) {
  const assigned = useRef(new Map<string, string>());
  const map = assigned.current;
  for (const k of [...map.keys()]) if (!selected.includes(k)) map.delete(k);
  for (const s of selected) {
    if (map.has(s)) continue;
    const free = STATION_COLORS.find((c) => ![...map.values()].includes(c));
    map.set(s, free ?? STATION_COLORS[0]!);
  }
  return (s: string) => map.get(s);
}

export function marksFor(events: DeformationEvent[] | undefined, stations: string[]): TimeMark[] {
  return (events ?? [])
    .filter((e) => e.stations.length === 0 || e.stations.some((s) => stations.includes(s)))
    .map((e) => ({ id: e.id, at: Date.parse(e.at), label: e.stations.length ? `${e.title} (${e.stations.join(", ")})` : e.title, step: e.step }));
}

export function GnssPage() {
  const t = useDT();
  const ws = useWorkspace();
  const net = useDfmNetwork();
  const perms = useDfmPermissions();
  const events = useEvents();
  const [marking, setMarking] = useState(false);

  const all = net.data?.monitoring.map((s) => s.code) ?? [];
  const fromUrl = (ws.params.get("stations") ?? "").split(",").filter((s) => all.includes(s));
  const selected = fromUrl.length ? fromUrl.slice(0, MAX_COMPARE) : all.slice(0, 1);
  const remove = (ws.params.get("remove") ?? "").split(",").filter((r): r is Removable => (REMOVABLE as readonly string[]).includes(r));
  const hidden = new Set((ws.params.get("hide") ?? "").split(",").filter(Boolean));
  const show = (s: Show) => !hidden.has(s);
  const colorOf = useStableColors(selected);

  const sols = useSolutionsMany(selected, ws.win, ws.reference, remove);
  const vel = useVelocities(ws.win, ws.reference, remove.includes("seasonal"));
  const data = sols.map((q) => q.data).filter((d): d is Solutions => !!d);
  const pending = sols.some((q) => q.isPending);
  const failed = sols.find((q) => q.isError);
  const start = Date.parse(ws.range.from);
  const end = Date.parse(ws.range.to);

  const panels: Panel[] = useMemo(() => {
    const comp = (k: "n" | "e" | "u", label: string): Panel => ({
      id: k,
      label,
      unit: t("unitMm"),
      series: data.map((d) => ({
        id: d.station,
        label: d.station,
        color: colorOf(d.station) ?? STATION_COLORS[0]!,
        t: d.t.map(Date.parse),
        y: d[k],
        sigma: d[`s${k}` as "sn" | "se" | "su"],
        outlier: d.outlier,
        provisional: d.product.map((p) => p === "rapid"),
        fitted: show("fit") && d[`fitted_${k}` as "fitted_n"].length ? d[`fitted_${k}` as "fitted_n"] : undefined,
      })),
    });
    return [comp("n", t("north")), comp("e", t("east")), comp("u", t("up"))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.map((d) => `${d.station}${d.t.length}${d.removed.join()}${d.reference}`).join("|"), hidden.size, ws.params.get("hide")]);

  const marks = marksFor(events.data, [...selected, ws.reference]);
  const toggleList = (key: string, list: string[], item: string) => ws.set({ [key]: (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]).join(",") });

  const toolbar = (
    <>
      <RangeControl />
      {net.data && <ReferenceControl stations={net.data.stations} />}
      <StationPicker label={t("stations")} stations={all} selected={selected} onChange={(s) => ws.set({ stations: s.join(",") })} max={MAX_COMPARE} colorOf={colorOf} />
      <PressGroup label={t("remove")} items={REMOVABLE.map((r) => ({ id: r, label: t(r === "trend" ? "removeTrend" : r === "seasonal" ? "removeSeasonal" : "removeSteps"), on: remove.includes(r) }))} onToggle={(id) => toggleList("remove", remove, id)} />
      <PressGroup label={t("show")} items={SHOW.map((s) => ({ id: s, label: t(s === "sigma" ? "showSigma" : s === "outliers" ? "showOutliers" : "showFit"), on: show(s) }))} onToggle={(id) => toggleList("hide", [...hidden], id)} />
    </>
  );
  const actions = (
    <>
      {perms.can("deformation.annotations.update") && (
        <Button size="sm" variant="secondary" onClick={() => setMarking(true)}>
          <Flag aria-hidden className="size-4" />
          {t("markEvent")}
        </Button>
      )}
      <ExportMenu
        items={[
          { label: t("exportSeriesCsv"), disabled: data.length === 0, run: () => downloadCsv(`gnss-${selected.join("-")}-${ws.reference}.csv`, seriesRows(data)) },
          { label: t("exportVelocitiesCsv"), disabled: !vel.data, run: () => vel.data && downloadCsv(`velocities-${ws.reference}.csv`, [["station", "ve_mm_yr", "vn_mm_yr", "vu_mm_yr", "se", "sn", "su", "radial", "from", "to", "reference"], ...vel.data.velocities.map((v) => [v.station, v.ve, v.vn, v.vu, v.se, v.sn, v.su, v.radial, vel.data!.from, vel.data!.to, vel.data!.reference])]) },
          { label: t("exportFigureSvg"), run: () => { const f = figure("gnss"); if (f) downloadSvg(`gnss-${selected.join("-")}.svg`, f); } },
          { label: t("exportFigurePng"), run: () => { const f = figure("gnss"); if (f) downloadPng(`gnss-${selected.join("-")}.png`, f); } },
        ]}
      />
    </>
  );
  const busy = sols.some((q) => q.isFetching) || vel.isFetching;
  const chartTitle = t("gnssChartTitle", { stations: selected.join(", "), reference: ws.reference });

  return (
    <DfmWorkspace title={t("navGnss")} about={{ question: t("gnssQuestion"), body: t("gnssDescription") }} actions={actions} toolbar={toolbar} busy={busy}>
      {net.isPending ? (
        <Loading label={t("loading")} />
      ) : net.error ? (
        <ErrorState error={net.error} onRetry={() => net.refetch()} />
      ) : (
        <div className="grid gap-[var(--d-gap)] lg:h-full lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-0">
          <section aria-label={chartTitle} className="min-w-0 rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))] lg:flex lg:min-h-0 lg:flex-col lg:rounded-none lg:border-0 lg:px-[min(1rem,var(--d-pad))] lg:py-[min(0.75rem,var(--d-pad))]">
            <p className="mb-2 text-xs text-fg-muted">
              <span className="font-medium text-fg">{chartTitle}</span>
              {" · "}
              {remove.length ? t("gnssRemoved", { parts: remove.map((r) => t(r === "trend" ? "removeTrend" : r === "seasonal" ? "removeSeasonal" : "removeSteps").toLowerCase()).join(", ") }) : t("gnssChartHint")}
            </p>
            <div className="min-w-0 lg:min-h-0 lg:flex-1">
              {failed ? (
                <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
              ) : pending && data.length === 0 ? (
                <Loading label={t("loading")} />
              ) : data.every((d) => d.t.length === 0) ? (
                <EmptyState title={t("noSolutions")} description={t("noSolutionsHint")} />
              ) : (
                <TimePanels title={chartTitle} figureId="gnss" panels={panels} marks={marks} start={start} end={end} onZoom={ws.setSpan} panelHeight={190} showSigma={show("sigma")} showOutliers={show("outliers")} fill />
              )}
            </div>
          </section>
          <aside aria-label={t("velocitiesTitle")} className="flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:min-h-0 lg:overflow-y-auto lg:border-s lg:border-line lg:bg-canvas lg:p-[min(0.75rem,var(--d-pad))]">
            {vel.isError && <ErrorState error={vel.error} onRetry={() => vel.refetch()} />}
            {selected.map((s) => (
              <VelocityCard key={s} station={s} color={colorOf(s)} v={vel.data?.velocities.find((x) => x.station === s) ?? null} skipped={vel.data?.skipped.find((x) => x.station === s)?.reason ?? null} events={events.data ?? []} sol={data.find((d) => d.station === s) ?? null} loading={vel.isPending} />
            ))}
          </aside>
        </div>
      )}
      {marking && net.data && <EventDialog open onClose={() => setMarking(false)} initial={{ stations: selected }} stations={net.data.stations.map((s) => s.code)} />}
    </DfmWorkspace>
  );
}

function Quality({ sol }: { sol: Solutions }) {
  const t = useDT();
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;
  const rapid = sol.product.filter((p) => p === "rapid").length;
  const p = sol.processing;
  return (
    <div className="mt-[var(--d-gap-s)] border-t border-line pt-[min(0.75rem,var(--d-pad))] text-xs">
      <h3 className="font-medium text-fg">{t("qualityTitle")}</h3>
      <dl className="mt-1 grid grid-cols-2 gap-x-[var(--d-gap-s)] gap-y-1">
        <dt className="text-fg-muted">{t("fixRate")}</dt>
        <dd className="tabular-nums">{t("percent", { value: Math.round(median(sol.fix_rate) * 100) })}</dd>
        <dt className="text-fg-muted">{t("phaseRms")}</dt>
        <dd className="tabular-nums">{t("mmValue", { value: plain(median(sol.rms_mm)) })}</dd>
        <dt className="text-fg-muted">{t("satellites")}</dt>
        <dd className="tabular-nums">{median(sol.satellites)}</dd>
      </dl>
      {rapid > 0 && <p className="mt-2 text-fg-muted">{t("rapidDays", { count: rapid })}</p>}
      {p.simulated && <p className="mt-2 font-medium text-warn">{t("simulatedNote")}</p>}
      <p className="mt-2 text-fg-muted">{t("provenance", { engine: p.engine, version: p.engine_version, hours: p.session_hours, frame: p.reference_frame, orbits: p.products.orbits, at: dayTime(p.processed_at), zone: zoneLabel(displayZone(), Date.parse(p.processed_at)) })}</p>
    </div>
  );
}

function seriesRows(data: Solutions[]): unknown[][] {
  const head = ["date", "station", "reference", "east_mm", "north_mm", "up_mm", "sigma_east_mm", "sigma_north_mm", "sigma_up_mm", "outlier", "product", "fix_rate", "rms_mm", "satellites", "fitted_east_mm", "fitted_north_mm", "fitted_up_mm", "removed", "engine"];
  return [head, ...data.flatMap((d) => d.t.map((tm, i) => [tm.slice(0, 10), d.station, d.reference, d.e[i], d.n[i], d.u[i], d.se[i], d.sn[i], d.su[i], d.outlier[i] ? 1 : 0, d.product[i], d.fix_rate[i], d.rms_mm[i], d.satellites[i], d.fitted_e[i] ?? "", d.fitted_n[i] ?? "", d.fitted_u[i] ?? "", d.removed.join(" "), `${d.processing.engine} ${d.processing.engine_version}`]))];
}

function PressGroup({ label, items, onToggle }: { label: string; items: { id: string; label: string; on: boolean }[]; onToggle: (id: string) => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-fg">{label}</span>
      <div role="group" aria-label={label} className="inline-flex w-fit overflow-hidden rounded-lg border border-line">
        {items.map((it, i) => (
          <button key={it.id} type="button" aria-pressed={it.on} onClick={() => onToggle(it.id)} className={`h-8 px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-accent ${i > 0 ? "border-s border-line" : ""} ${it.on ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-surface-2"}`}>
            {it.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function VelocityCard({ station, color, v, skipped, events, sol, loading }: { station: string; color?: string; v: Velocity | null; skipped: string | null; events: DeformationEvent[]; sol: Solutions | null; loading: boolean }) {
  const t = useDT();
  const speed = v ? Math.hypot(v.ve, v.vn) : 0;
  const az = v ? ((Math.atan2(v.ve, v.vn) * 180) / Math.PI + 360) % 360 : 0;
  return (
    <Card>
      <header className="flex items-center justify-between gap-2 border-b border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          {color && <span aria-hidden className="inline-block size-3 rounded-full" style={{ background: color }} />}
          {t("velocityOf", { station })}
        </h2>
        {v && <Badge tone="neutral">{t("epochsCount", { count: v.n_epochs })}</Badge>}
      </header>
      {loading ? (
        <Loading label={t("loading")} />
      ) : !v ? (
        <p className="px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm text-fg-muted">{skipped === "reference_station" ? t("skippedReference") : skipped === "too_few_epochs" ? t("skippedFew") : t("noData")}</p>
      ) : (
        <div className="px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm">
          <dl className="grid grid-cols-3 gap-2">
            {(["ve", "vn", "vu"] as const).map((k) => (
              <div key={k}>
                <dt className="text-xs text-fg-muted">{t(k === "ve" ? "east" : k === "vn" ? "north" : "up")}</dt>
                <dd className="font-semibold tabular-nums">{signed(v[k])}</dd>
                <dd className="text-xs tabular-nums text-fg-muted">{`± ${plain(v[k === "ve" ? "se" : k === "vn" ? "sn" : "su"])}`}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-xs text-fg-muted">{t("unitMmYr")}</p>
          <dl className="mt-[var(--d-gap-s)] grid grid-cols-2 gap-x-[var(--d-gap-s)] gap-y-2 border-t border-line pt-[min(0.75rem,var(--d-pad))] text-xs">
            <dt className="text-fg-muted">{t("horizontal")}</dt>
            <dd className="tabular-nums">{t("speedAz", { speed: plain(speed), az: Math.round(az) })}</dd>
            <dt className="text-fg-muted">{t("colRadial")}</dt>
            <dd className="tabular-nums">{pm(v.radial, Math.hypot(v.se, v.sn) / Math.SQRT2)}</dd>
            <dt className="text-fg-muted">{t("wrms")}</dt>
            <dd className="tabular-nums">{t("wrmsValue", { e: plain(v.wrms_e), n: plain(v.wrms_n), u: plain(v.wrms_u) })}</dd>
            <dt className="text-fg-muted">{t("colCoverage")}</dt>
            <dd className="tabular-nums">{t("percent", { value: Math.round(v.coverage * 100) })}</dd>
          </dl>
          {v.steps.length > 0 && (
            <div className="mt-[var(--d-gap-s)] border-t border-line pt-[min(0.75rem,var(--d-pad))]">
              <h3 className="text-xs font-medium text-fg">{t("stepsEstimated")}</h3>
              <ul className="mt-1 space-y-1 text-xs">
                {v.steps.map((s) => (
                  <li key={s.at}>
                    <span className="text-fg">{events.find((e) => e.id === s.event_id)?.title ?? day(s.at)}</span>
                    <span className="block tabular-nums text-fg-muted">{t("stepValue", { e: signed(s.e), n: signed(s.n), u: signed(s.u) })}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {sol && sol.t.length > 0 && <Quality sol={sol} />}
        </div>
      )}
    </Card>
  );
}
