/**
 * Are the station pairs moving apart? The rate of every pair as a matrix (extension warm, shortening cool), and the
 * length change through time of the pair picked in it: the classic baseline-extension view.
 */
import { useMemo } from "react";
import { Card, CardHeader, EmptyState, ErrorState, Loading, Table, Td, Th } from "@kalderaio/ui";
import { useBaselines, useBaselineSeries, useEvents } from "../api/client";
import type { Baseline } from "../api/schemas";
import { marksFor } from "../gnss/GnssPage";
import { DOWN, pm, plain, signed, UP } from "../shared/format";
import { DfmWorkspace, ExportMenu, RangeControl, useDT } from "../shared/frame";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { TimePanels } from "../shared/TimePanels";
import { useDfmNetwork } from "../shared/useNetwork";
import { useWorkspace } from "../shared/useWorkspace";

/** Fill strength by how far the rate stands out from its uncertainty and how large it is. */
function cellStyle(b: Baseline, max: number) {
  const significant = Math.abs(b.rate) > 2 * b.rate_sigma;
  // Capped so the value stays readable on the fill in both themes.
  const a = significant ? 0.14 + 0.36 * Math.min(1, Math.abs(b.rate) / max) : 0;
  return { background: a ? `color-mix(in srgb, ${b.rate > 0 ? UP : DOWN} ${Math.round(a * 100)}%, var(--c-surface))` : undefined };
}

export function BaselinesPage() {
  const t = useDT();
  const ws = useWorkspace();
  const net = useDfmNetwork();
  const bl = useBaselines(ws.win);
  const events = useEvents();
  const list = useMemo(() => bl.data?.baselines ?? [], [bl.data]);
  const fastest = [...list].sort((a, b) => b.rate - a.rate)[0];
  const pair = list.find((b) => b.id === ws.params.get("pair")) ?? fastest ?? null;
  const series = useBaselineSeries(pair?.id ?? null, ws.win);
  const codes = net.data?.stations.map((s) => s.code) ?? [];
  const max = Math.max(1, ...list.map((b) => Math.abs(b.rate)));
  const find = (a: string, b: string) => list.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  const start = Date.parse(ws.range.from);
  const end = Date.parse(ws.range.to);

  const toolbar = <RangeControl />;
  const actions = (
    <ExportMenu
      items={[
        { label: t("exportBaselinesCsv"), disabled: !list.length, run: () => downloadCsv("baselines.csv", [["baseline", "a", "b", "length_m", "rate_mm_yr", "rate_sigma", "change_mm", "epochs", "from", "to"], ...list.map((b) => [b.id, b.a, b.b, b.length_m, b.rate, b.rate_sigma, b.change_mm, b.n_epochs, bl.data!.from, bl.data!.to])]) },
        { label: t("exportSeriesCsv"), disabled: !series.data, run: () => series.data && downloadCsv(`baseline-${series.data.id}.csv`, [["date", "baseline", "length_change_mm", "sigma_mm"], ...series.data.t.map((tm, i) => [tm.slice(0, 10), series.data!.id, series.data!.dl[i], series.data!.sdl[i]])]) },
        { label: t("exportFigureSvg"), run: () => { const f = figure("baseline"); if (f) downloadSvg(`baseline-${pair?.id}.svg`, f); } },
        { label: t("exportFigurePng"), run: () => { const f = figure("baseline"); if (f) downloadPng(`baseline-${pair?.id}.png`, f); } },
      ]}
    />
  );

  return (
    <DfmWorkspace title={t("navBaselines")} about={{ question: t("baselinesQuestion"), body: t("baselinesDescription") }} actions={actions} toolbar={toolbar} busy={bl.isFetching || series.isFetching}>
      {bl.isPending || net.isPending ? (
        <Loading label={t("loading")} />
      ) : bl.isError ? (
        <ErrorState error={bl.error} onRetry={() => bl.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState title={t("noBaselines")} description={t("noSolutionsHint")} />
      ) : (
        <div className="grid gap-[var(--d-gap)] lg:h-full lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-0">
            <Card className="lg:col-start-1 lg:row-start-1 lg:rounded-none lg:shadow-none lg:border-0 lg:border-e">
              <CardHeader title={t("matrixTitle")} description={t("matrixDescription")} />
              <div className="overflow-x-auto p-[min(1rem,var(--d-pad))]">
                <table className="border-separate border-spacing-1 text-xs" aria-label={t("matrixTitle")}>
                  <thead>
                    <tr>
                      <td />
                      {codes.slice(1).map((c) => (
                        <th key={c} scope="col" className="px-1 pb-1 font-medium text-fg-muted">{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {codes.slice(0, -1).map((a, i) => (
                      <tr key={a}>
                        <th scope="row" className="pe-2 text-end font-medium text-fg-muted">{a}</th>
                        {codes.slice(1).map((b, j) => {
                          if (j < i) return <td key={b} />;
                          const x = find(a, b);
                          if (!x) return <td key={b} className="h-10 min-w-12 rounded-md bg-surface-2 text-center text-fg-subtle">—</td>;
                          const on = pair?.id === x.id;
                          return (
                            <td key={b} className="p-0">
                              <button
                                type="button"
                                aria-pressed={on}
                                aria-label={t("pairCell", { a: x.a, b: x.b, rate: pm(x.rate, x.rate_sigma) })}
                                onClick={() => ws.set({ pair: x.id })}
                                className={`h-10 w-full min-w-12 rounded-md border px-1 text-center tabular-nums focus-visible:outline-2 focus-visible:outline-accent ${on ? "border-fg ring-2 ring-fg" : "border-line"}`}
                                style={cellStyle(x, max)}
                              >
                                {signed(x.rate, 0)}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-[var(--d-gap-s)] flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: UP }} />{t("legendExtension")}</span>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: DOWN }} />{t("legendShortening")}</span>
                  <span>{t("legendFaint")}</span>
                </p>
              </div>
            </Card>
            <Card className="lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:min-h-0 lg:flex-col lg:rounded-none lg:shadow-none lg:border-0">
              <CardHeader title={pair ? t("baselineTitle", { a: pair.a, b: pair.b }) : t("navBaselines")} description={pair ? t("baselineSummary", { length: plain(pair.length_m / 1000, 3), rate: pm(pair.rate, pair.rate_sigma), change: signed(pair.change_mm) }) : undefined} />
              <div className="p-[min(1rem,var(--d-pad))] lg:min-h-0 lg:flex-1">
                {series.isError ? (
                  <ErrorState error={series.error} onRetry={() => series.refetch()} />
                ) : !series.data ? (
                  <Loading label={t("loading")} />
                ) : (
                  <TimePanels
                    title={t("baselineTitle", { a: series.data.a, b: series.data.b })}
                    figureId="baseline"
                    panels={[{ id: "dl", label: t("lengthChange"), unit: t("unitMm"), series: [{ id: series.data.id, label: series.data.id, color: "var(--dfm-s1)", t: series.data.t.map(Date.parse), y: series.data.dl, sigma: series.data.sdl }] }]}
                    marks={marksFor(events.data, [series.data.a, series.data.b])}
                    start={start}
                    end={end}
                    onZoom={ws.setSpan}
                    panelHeight={300}
                    fill
                  />
                )}
              </div>
            </Card>
          <Card className="lg:col-start-1 lg:row-start-2 lg:min-h-0 lg:overflow-y-auto lg:rounded-none lg:shadow-none lg:border-0 lg:border-e lg:border-t">
            <CardHeader title={t("allBaselines")} />
            <div className="overflow-x-auto">
              <Table label={t("allBaselines")}>
                <thead>
                  <tr>
                    <Th>{t("colPair")}</Th>
                    <Th>{t("colLength")}</Th>
                    <Th>{t("colRate")}</Th>
                    <Th>{t("colChange")}</Th>
                    <Th>{t("colEpochs")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {[...list].sort((a, b) => Math.abs(b.rate) - Math.abs(a.rate)).map((b) => (
                    <tr key={b.id}>
                      <Td>
                        <button type="button" aria-pressed={pair?.id === b.id} className="font-medium text-link hover:underline" onClick={() => ws.set({ pair: b.id })}>{`${b.a} – ${b.b}`}</button>
                      </Td>
                      <Td><span className="tabular-nums">{t("kmValue", { value: plain(b.length_m / 1000, 3) })}</span></Td>
                      <Td><span className="tabular-nums">{pm(b.rate, b.rate_sigma)}</span></Td>
                      <Td><span className="tabular-nums">{signed(b.change_mm)}</span></Td>
                      <Td><span className="tabular-nums">{b.n_epochs}</span></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          </Card>
        </div>
      )}
    </DfmWorkspace>
  );
}
