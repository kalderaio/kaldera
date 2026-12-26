/** How the classifier's suggestions compare with analysts' final types: the confusion matrix first, then the details. */
import { useMemo } from "react";
import { Link } from "react-router";
import { formatNumber, useDisplayZone, useLocale, useT } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { Card, CardHeader, EmptyState, ErrorState, Loading, PageHeader, StatTile, Table, Td, Th } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { typeInfo, useAllEvents, useEventTypes, useVolcanoes, type EventType } from "../api";
import { TypePill } from "../events/pills";
import { CatalogueSwitcher } from "../catalogues/CatalogueSwitcher";
import { volcanoesOf } from "../catalogues/current";
import { useCurrentCatalogue } from "../catalogues/useCurrentCatalogue";
import { pickerMessages } from "../messages";
import { percent } from "../picker/SuggestionCard";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import type { Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { localTime } from "../shared/util";
import { agreement, REVIEWED, type Agreement } from "./agreement";
import { ConfusionMatrix } from "./ConfusionMatrix";

const PRESETS: Preset[] = [
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
  { id: "365d", days: 365, label: "range365d" },
];
const MAX_DAYS = 3660;
const DISAGREEMENTS_SHOWN = 200;

export function ClassifierPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const current = useCurrentCatalogue();
  const catalogue = current.id;
  const covered = volcanoesOf(volcanoes.data, current.catalogue);
  const { volcano, missing } = useChosenVolcano(covered);
  const tz = useDisplayZone(volcano?.timezone);
  const { range, setPreset, setCustom } = useDateRange({ presets: PRESETS, defaultId: "90d", maxDays: MAX_DAYS, tz });
  const q = useAllEvents(volcano ? { volcano: volcano.id, catalogue, start: range.start, end: range.end, statuses: [...REVIEWED] } : null);
  const order = useMemo(() => (types.data ?? []).map((x) => x.code), [types.data]);
  const a = useMemo(() => (q.data ? agreement(q.data.events, order) : null), [q.data, order]);

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} reason={(name) => t("notCovered", { catalogue: current.catalogue?.display_name || catalogue, volcano: name })} headingLevel={1} action={<CatalogueSwitcher current={current} />} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  return (
    <>
      <PageHeader title={t("classifierTitle")} description={t("classifierDescription", { volcano: volcano.display_name })} actions={<CatalogueSwitcher current={current} />} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangePicker range={range} presets={PRESETS} maxDays={MAX_DAYS} tz={tz} onPreset={setPreset} onCustom={setCustom} />
      </div>

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isPending || !a ? (
        <Loading label={t("loading")} />
      ) : a.n === 0 ? (
        <Card><EmptyState headingLevel={2} title={t("classifierEmpty")} description={t("classifierEmptyBody")} /></Card>
      ) : (
        <>
          {q.data!.truncated && <p role="status" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">{t("classifierTruncated", { n: formatNumber(q.data!.events.length) })}</p>}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader title={t("matrixTitle")} description={t("matrixDescription")} />
              <div className="overflow-x-auto p-4">
                <Matrix a={a} types={types.data} locale={locale} />
              </div>
            </Card>
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3">
                <StatTile label={t("overallAgreement")} value={a.overall == null ? "–" : percent(a.overall)} hint={t("agreementOf", { agree: formatNumber(a.agree), n: formatNumber(a.n) })} />
                <StatTile label={t("reviewedEvents")} value={formatNumber(q.data!.events.length)} hint={`${formatNumber(a.n)} ${t("withSuggestion")}`} />
              </div>
              <Card>
                <CardHeader title={t("perTypeTitle")} />
                <ul className="flex flex-col gap-2 p-4">
                  {a.perType.map((p) => {
                    const info = typeInfo(types.data, p.type, locale);
                    return (
                      <li key={p.type} className="grid grid-cols-[4.5rem_minmax(0,1fr)_3rem] items-center gap-2 text-xs" aria-label={t("perTypeBar", { type: p.type, pct: percent(p.share), n: p.n })}>
                        <span className="truncate font-semibold text-fg" title={info.name}>{p.type}</span>
                        <span aria-hidden className="h-2.5 rounded-sm bg-surface-2">
                          <span className="block h-full rounded-sm" style={{ width: `${Math.max(1, p.share * 100)}%`, backgroundColor: info.color }} />
                        </span>
                        <span className="text-end tabular-nums text-fg-muted">{percent(p.share)}</span>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </div>
          </div>

          <Card className="mt-4">
            <CardHeader title={t("disagreementsTitle")} description={a.disagreements.length ? t("disagreementsCount", { count: formatNumber(a.disagreements.length) }) : undefined} />
            {a.disagreements.length === 0 ? (
              <EmptyState title={t("disagreementsEmpty")} description="" />
            ) : (
              <div className="overflow-x-auto">
                <Table label={t("disagreementsTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
                      <Th>{t("colFinal")}</Th>
                      <Th>{t("colSuggestion")}</Th>
                      <Th align="right">{t("colConfidence")}</Th>
                      <Th>{t("colSuggestedBy")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.disagreements.slice(0, DISAGREEMENTS_SHOWN).map((e) => {
                      const fin = typeInfo(types.data, e.type, locale);
                      const sug = typeInfo(types.data, e.classification!.suggested_type, locale);
                      const time = localTime(e.time, tz);
                      return (
                        <tr key={e.id}>
                          <Td>
                            <Link to={`../events/${e.id}`} relative="path" aria-label={t("openEvent", { type: e.type, time })} className="font-mono text-xs tabular-nums text-link hover:underline">{time}</Link>
                          </Td>
                          <Td><TypePill code={e.type} color={fin.color} title={fin.name} /></Td>
                          <Td><TypePill code={e.classification!.suggested_type} color={sug.color} title={sug.name} /></Td>
                          <Td align="right"><span className="tabular-nums">{percent(e.classification!.confidence)}</span></Td>
                          <Td><span className="text-xs text-fg-muted">{e.classification!.method === "model" ? `${t("suggestionByModel")} ${e.classification!.model}`.trim() : t("suggestionByRules")}</span></Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function Matrix({ a, types, locale }: { a: Agreement; types: EventType[] | undefined; locale: string }) {
  const t = useT(pickerMessages);
  return (
    <ConfusionMatrix
      rows={a.rows}
      cols={a.cols}
      counts={a.counts}
      types={types}
      locale={locale}
      label={t("matrixLabel", { n: a.n })}
      corner={`${t("finalType")} ↓ / ${t("suggestedType")} →`}
      cellTitle={(r, c, count, pct) => t("matrixCell", { final: r, suggested: c, count, pct })}
    />
  );
}
