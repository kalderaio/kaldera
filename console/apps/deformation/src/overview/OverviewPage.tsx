/**
 * Is the volcano inflating, deflating or stable? The verdict first, then the numbers behind it, the map of
 * velocities with the preferred source, and what changed in the window.
 */
import { useState } from "react";
import { Link } from "react-router";
import { Activity, ArrowDownUp, Clock, Gauge, Minus, Radio, Ruler, TrendingDown, TrendingUp } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Card, CardHeader, EmptyState, ErrorState, ListFilter, Loading, Pager, StatTile, Table, Td, textMatches, Th, usePaged } from "@openkaldera/ui";
import { useEvents, useModels, useSummary, useVelocities } from "../api/client";
import type { Change, DeformationState, Summary } from "../api/schemas";
import { day, DOWN, pm, signed, UP, volume } from "../shared/format";
import { DfmPage, ExportMenu, RangeControl, ReferenceControl, useDT } from "../shared/frame";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { useDfmNetwork } from "../shared/useNetwork";
import { useWorkspace } from "../shared/useWorkspace";
import { VectorMap } from "../shared/VectorMap";

const STATE_KEY: Record<DeformationState, "stateInflating" | "stateDeflating" | "stateStable" | "stateUnknown"> = { inflating: "stateInflating", deflating: "stateDeflating", stable: "stateStable", unknown: "stateUnknown" };

export function OverviewPage() {
  const t = useDT();
  const ws = useWorkspace();
  const base = useCurrentApp()?.basePath ?? "/deformation";
  const net = useDfmNetwork();
  const sum = useSummary(ws.win, ws.reference);
  const vel = useVelocities(ws.win, ws.reference);
  const models = useModels();
  const events = useEvents();
  const [query, setQuery] = useState("");
  const velocities = vel.data?.velocities ?? [];
  const { rows: shown, pager } = usePaged(velocities.filter((v) => textMatches(query, v.station)), query);
  const preferred = models.data?.find((m) => m.preferred) ?? null;
  const qs = ws.params.toString() ? `?${ws.params.toString()}` : "";

  const toolbar = (
    <>
      <RangeControl />
      {net.data && <ReferenceControl stations={net.data.stations} />}
      <div className="ms-auto">
        <ExportMenu
          items={[
            { label: t("exportVelocitiesCsv"), disabled: !vel.data, run: () => vel.data && downloadCsv(`velocities-${ws.reference}.csv`, [["station", "ve_mm_yr", "vn_mm_yr", "vu_mm_yr", "se", "sn", "su", "corr_en", "epochs", "from", "to", "reference"], ...vel.data.velocities.map((v) => [v.station, v.ve, v.vn, v.vu, v.se, v.sn, v.su, v.corr_en, v.n_epochs, vel.data!.from, vel.data!.to, vel.data!.reference])]) },
            { label: t("exportMapSvg"), run: () => { const f = figure("overview-map"); if (f) downloadSvg("deformation-map.svg", f); } },
            { label: t("exportMapPng"), run: () => { const f = figure("overview-map"); if (f) downloadPng("deformation-map.png", f); } },
          ]}
        />
      </div>
    </>
  );

  return (
    <DfmPage title={t("overviewTitle")} description={t("overviewDescription")} toolbar={toolbar}>
      {sum.isPending || net.isPending ? (
        <Loading label={t("loading")} />
      ) : sum.isError ? (
        <ErrorState error={sum.error} onRetry={() => sum.refetch()} />
      ) : net.error || !net.data ? (
        <ErrorState error={net.error} onRetry={() => net.refetch()} />
      ) : (
        <>
          <StateBanner s={sum.data} />
          <div className="mb-[var(--d-gap-l)] grid grid-cols-2 gap-[var(--d-gap-s)] md:grid-cols-3 2xl:grid-cols-6">
            <StatTile
              label={t("tileUplift")}
              icon={ArrowDownUp}
              value={sum.data.uplift ? <span className="tabular-nums">{signed(sum.data.uplift.rate)}<span className="ms-1 text-sm font-normal text-fg-muted">{t("unitMmYrShort")}</span></span> : "—"}
              hint={sum.data.uplift ? t("tileUpliftHint", { station: sum.data.uplift.station, sigma: signed(sum.data.uplift.sigma).replace("+", "") }) : t("noData")}
            />
            <StatTile
              label={t("tileBaseline")}
              icon={Ruler}
              value={sum.data.extension ? <span className="tabular-nums">{signed(sum.data.extension.rate)}<span className="ms-1 text-sm font-normal text-fg-muted">{t("unitMmYrShort")}</span></span> : "—"}
              hint={sum.data.extension ? t("tileBaselineHint", { a: sum.data.extension.a, b: sum.data.extension.b }) : t("noData")}
            />
            <StatTile
              label={t("tileTilt")}
              icon={Activity}
              value={sum.data.tilt ? <span className="tabular-nums">{signed(sum.data.tilt.rate, 2)}<span className="ms-1 text-sm font-normal text-fg-muted">{t("unitUradDay")}</span></span> : "—"}
              hint={sum.data.tilt ? t("tileTiltHint", { station: sum.data.tilt.station }) : t("noData")}
            />
            <StatTile
              label={t("tileEdm")}
              icon={Gauge}
              value={sum.data.edm ? <span className="tabular-nums">{signed(sum.data.edm.rate_mm_per_day, 2)}<span className="ms-1 text-sm font-normal text-fg-muted">{t("unitMmDay")}</span></span> : "—"}
              hint={sum.data.edm ? t("tileEdmHint", { line: sum.data.edm.line }) : t("noData")}
            />
            <StatTile
              label={t("tileReporting")}
              icon={Radio}
              tone={sum.data.stations.stopped > 0 ? "bad" : sum.data.stations.late > 0 ? "warn" : "ok"}
              value={<span className="tabular-nums">{t("ofTotal", { n: sum.data.stations.reporting, total: sum.data.stations.total })}</span>}
              hint={t("tileReportingHint", { late: sum.data.stations.late, stopped: sum.data.stations.stopped })}
            />
            <StatTile label={t("tileLatest")} icon={Clock} value={<span className="text-xl">{sum.data.latest_epoch ? day(sum.data.latest_epoch) : "—"}</span>} hint={t("tileLatestHint")} />
          </div>

          <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)]">
            <Card>
              <CardHeader title={t("mapTitle")} description={t("mapDescription", { reference: ws.reference })} />
              <div className="p-[min(1rem,var(--d-pad))]">
                {vel.data && vel.data.velocities.length > 0 ? (
                  <VectorMap
                    label={t("mapTitle")}
                    figureId="overview-map"
                    volcano={net.data.volcano}
                    stations={net.data.stations}
                    vectors={vel.data.velocities.map((v) => ({ ...v, corr: v.corr_en }))}
                    source={preferred ? { lon: preferred.source.lon, lat: preferred.source.lat, depth_km: preferred.source.depth_km, label: t("sourceLabel", { depth: signed(preferred.source.depth_km, 1).replace("+", "") }) } : null}
                  />
                ) : vel.isPending ? (
                  <Loading label={t("loading")} />
                ) : (
                  <EmptyState title={t("noVelocities")} description={t("noVelocitiesHint")} />
                )}
              </div>
            </Card>
            <div className="flex min-w-0 flex-col gap-[var(--d-gap-l)]">
              <Card>
                <CardHeader title={t("changesTitle")} description={t("changesDescription")} />
                <ul tabIndex={0} aria-label={t("changesTitle")} className="max-h-96 divide-y divide-line overflow-y-auto">
                  {sum.data.changes.length === 0 && <li className="px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm text-fg-muted">{t("changesNone")}</li>}
                  {sum.data.changes.map((c, i) => (
                    <ChangeItem key={i} c={c} s={sum.data} />
                  ))}
                </ul>
                <div className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-sm">
                  <Link className="text-link hover:underline" to={`${base}/events${qs}`}>{t("allEvents", { count: events.data?.length ?? 0 })}</Link>
                </div>
              </Card>
              <Card>
                <CardHeader title={t("preferredTitle")} description={preferred ? preferred.title : t("preferredNone")} />
                {preferred && (
                  <dl className="grid grid-cols-2 gap-x-[var(--d-gap)] gap-y-[var(--d-gap-s)] px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm">
                    <div>
                      <dt className="text-xs text-fg-muted">{t("depth")}</dt>
                      <dd className="tabular-nums font-semibold">{t("kmValue", { value: pm(preferred.source.depth_km, preferred.source.sigma.depth_km, 2).replace("+", "") })}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("volumeRate")}</dt>
                      <dd className="tabular-nums font-semibold">{t("volumeValue", { value: volume(preferred.source.dv_m3_per_yr) })}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("offsetFromSummit")}</dt>
                      <dd className="tabular-nums">{t("enKm", { e: signed(preferred.source.east_km, 2), n: signed(preferred.source.north_km, 2) })}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("fitQuality")}</dt>
                      <dd className="tabular-nums">{t("varianceReduction", { value: Math.round(preferred.fit.variance_reduction * 100) })}</dd>
                    </div>
                  </dl>
                )}
                <div className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-sm">
                  <Link className="text-link hover:underline" to={`${base}/model${qs}${preferred ? `${qs ? "&" : "?"}run=${preferred.id}` : ""}`}>{t("openModel")}</Link>
                </div>
              </Card>
            </div>
          </div>

          {vel.data && vel.data.velocities.length > 0 && (
            <Card className="mt-[var(--d-gap-l)]">
              <CardHeader title={t("velocitiesTitle")} description={t("velocitiesDescription")} actions={<ListFilter count={velocities.length} value={query} onChange={setQuery} />} />
              <div className="overflow-x-auto">
                <Table label={t("velocitiesTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("colStation")}</Th>
                      <Th>{t("colEast")}</Th>
                      <Th>{t("colNorth")}</Th>
                      <Th>{t("colUp")}</Th>
                      <Th>{t("colRadial")}</Th>
                      <Th>{t("colCoverage")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((v) => {
                      return (
                        <tr key={v.station}>
                          <Td>
                            <Link className="font-medium text-link hover:underline" to={`${base}/gnss?${new URLSearchParams({ ...Object.fromEntries(ws.params), stations: v.station })}`}>{v.station}</Link>
                          </Td>
                          <Td><span className="tabular-nums">{pm(v.ve, v.se)}</span></Td>
                          <Td><span className="tabular-nums">{pm(v.vn, v.sn)}</span></Td>
                          <Td>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              {v.vu > 0 ? <TrendingUp aria-hidden className="size-3.5" style={{ color: UP }} /> : <TrendingDown aria-hidden className="size-3.5" style={{ color: DOWN }} />}
                              {pm(v.vu, v.su)}
                            </span>
                          </Td>
                          <Td><span className="tabular-nums">{signed(v.radial)}</span></Td>
                          <Td><span className="tabular-nums">{t("percent", { value: Math.round(v.coverage * 100) })}</span></Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
              {velocities.length > 25 && <Pager {...pager} noun={t("stationsNoun")} />}
              <p className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-xs text-fg-muted">{t("unitsNote", { reference: vel.data.reference, engine: vel.data.processing.engine })}{vel.data.processing.simulated && <span className="font-medium text-warn"> {t("simulatedNote")}</span>}</p>
            </Card>
          )}
        </>
      )}
    </DfmPage>
  );
}

function StateBanner({ s }: { s: Summary }) {
  const t = useDT();
  const Icon = s.state === "inflating" ? TrendingUp : s.state === "deflating" ? TrendingDown : Minus;
  const color = s.state === "inflating" ? UP : s.state === "deflating" ? DOWN : "var(--c-fg-muted)";
  return (
    <section role="status" aria-live="polite" aria-label={t("stateLabel")} className="mb-[var(--d-gap-l)] flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-[var(--d-gap-s)] rounded-xl border border-line bg-surface px-[var(--d-pad)] py-[min(1rem,var(--d-pad))]" style={{ borderInlineStartWidth: 6, borderInlineStartColor: color }}>
      <Icon aria-hidden className="size-9 shrink-0" style={{ color }} />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">{t("stateLabel")}</p>
        <p className="text-2xl font-semibold text-fg">{t(STATE_KEY[s.state])}</p>
        <p className="text-sm text-fg-muted">
          {s.radial_rate !== null && s.radial_sigma !== null ? t("stateDetail", { rate: pm(s.radial_rate, s.radial_sigma) }) : t("stateNoData")}
          {" "}
          {s.previous_state !== "unknown" && (s.previous_state === s.state ? t("stateSame") : t("stateWas", { state: t(STATE_KEY[s.previous_state]).toLowerCase() }))}
        </p>
      </div>
    </section>
  );
}

function ChangeItem({ c, s }: { c: Change; s: Summary }) {
  const t = useDT();
  const text =
    c.kind === "state_changed"
      ? t("changeState", { state: t(STATE_KEY[s.state]).toLowerCase(), previous: t(STATE_KEY[s.previous_state]).toLowerCase() })
      : c.kind === "rate_up"
        ? t("changeRateUp", { value: signed(c.value ?? 0), previous: signed(c.previous ?? 0) })
        : c.kind === "rate_down"
          ? t("changeRateDown", { value: signed(c.value ?? 0), previous: signed(c.previous ?? 0) })
          : c.kind === "station_stopped"
            ? t("changeStopped", { station: c.station ?? "", date: c.at ? day(c.at) : "—" })
            : c.kind === "station_late"
              ? t("changeLate", { station: c.station ?? "", date: c.at ? day(c.at) : "—" })
              : c.kind === "model_preferred"
                ? t("changeModel", { title: c.title ?? "", volume: volume(c.value ?? 0) })
                : t("changeEvent", { title: c.title ?? "", date: c.at ? day(c.at) : "—" });
  const tone = c.kind === "station_stopped" ? "bg-bad" : c.kind === "station_late" ? "bg-warn" : c.kind === "event" ? "bg-fg-subtle" : "bg-accent";
  return (
    <li className="flex items-start gap-[var(--d-gap-s)] px-[min(1rem,var(--d-pad))] py-2.5 text-sm text-fg">
      <span aria-hidden className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${tone}`} />
      <span>{text}</span>
    </li>
  );
}
