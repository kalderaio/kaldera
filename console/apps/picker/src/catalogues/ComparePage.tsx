/** A catalogue against main for one period: how many events agree, their types, and how close the picks are. */
import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { formatNumber, useDisplayZone, useLocale, useT } from "@openkaldera/app-sdk";
import { Card, CardHeader, EmptyState, ErrorState, Field, linkButtonClass, Loading, PageHeader, ProportionBar, Select, StatTile, Table, Td, Th } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { MAIN, typeInfo, useAllEvents, useCatalogueDoc, useCompare, useEventTypes, useVolcanoes } from "../api";
import { ConfusionMatrix } from "../classifier/ConfusionMatrix";
import { TypePill } from "../events/pills";
import { pickerMessages } from "../messages";
import { useAppBase } from "./useCurrentCatalogue";
import { percent } from "../picker/SuggestionCard";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import { zonedDate, type Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { localTime } from "../shared/util";
import { catalogueName, KindBadge } from "./CatalogueSwitcher";
import { boxStats, histogram, pickDifferences, typeAgreement, unmatched, type Bin } from "./compareData";
import { volcanoesOf } from "./current";
import { eventHref } from "./EventCatalogue";

const PRESETS: Preset[] = [
  { id: "7d", days: 7, label: "range7d" },
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
];
const MAX_DAYS = 366;
const TOLERANCES = [1, 2, 5, 10];
const UNMATCHED_SHOWN = 200;

export function ComparePage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const doc = useCatalogueDoc(id);
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const covered = volcanoesOf(volcanoes.data, doc.data ?? null);
  const volcano = covered.find((v) => v.id === params.get("volcano")) ?? covered[0] ?? null;
  const tz = useDisplayZone(volcano?.timezone);
  const { range, setPreset, setCustom } = useDateRange({ presets: PRESETS, defaultId: "30d", maxDays: MAX_DAYS, tz });
  const tolerance = TOLERANCES.includes(Number(params.get("tolerance"))) ? Number(params.get("tolerance")) : 2;
  const ready = !!doc.data && !!volcano && id !== MAIN;
  const cmp = useCompare(ready ? { id, start: range.start, end: range.end, tolerance_s: tolerance, volcano: volcano!.id } : null);
  const here = useAllEvents(ready ? { volcano: volcano!.id, catalogue: id, start: range.start, end: range.end } : null);
  const main = useAllEvents(ready ? { volcano: volcano!.id, catalogue: MAIN, start: range.start, end: range.end } : null);
  const diffs = useMemo(() => (cmp.data ? pickDifferences(cmp.data.matches, here.data?.events ?? [], main.data?.events ?? []) : {}), [cmp.data, here.data, main.data]);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  if (doc.isPending || volcanoes.isPending) return <Loading label={t("loading")} />;
  if (doc.isError) {
    return (doc.error as { status?: number }).status === 404 ? (
      <EmptyState headingLevel={1} title={t("catalogueNotFound")} description={t("catalogueNotFoundBody")} />
    ) : (
      <ErrorState error={doc.error} onRetry={() => doc.refetch()} />
    );
  }
  const c = doc.data;
  if (c.id === MAIN) return <EmptyState headingLevel={1} title={t("compareEmpty")} description={t("compareMainSelf")} />;
  const name = catalogueName(t, c);

  return (
    <>
      <PageHeader title={t("compareTitle", { name })} description={t("compareDescription", { tolerance: formatNumber(tolerance) })} actions={
          <>
            <KindBadge kind={c.kind} agency={c.settings.source?.agency} />
            <Link to="../match" relative="path" className={linkButtonClass()}>{t("extByLocation")}</Link>
          </>
        }
      />
      <div className="mb-[var(--d-gap)] flex flex-wrap items-end gap-[var(--d-gap-s)]">
        <DateRangePicker range={range} presets={PRESETS} maxDays={MAX_DAYS} tz={tz} onPreset={setPreset} onCustom={setCustom} />
        {covered.length > 1 && (
          <Field label={t("copyVolcano")}>
            <Select width="auto" value={volcano?.id ?? ""} onChange={(e) => set("volcano", e.target.value)} options={covered.map((v) => ({ value: v.id, label: v.display_name }))} />
          </Field>
        )}
        <Field label={t("compareTolerance")}>
          <Select width="auto" value={String(tolerance)} onChange={(e) => set("tolerance", e.target.value === "2" ? "" : e.target.value)} options={TOLERANCES.map((n) => ({ value: String(n), label: t("toleranceValue", { n }) }))} />
        </Field>
      </div>

      {cmp.isError ? (
        <ErrorState error={cmp.error} onRetry={() => cmp.refetch()} />
      ) : !cmp.data ? (
        <Loading label={t("loading")} />
      ) : cmp.data.counts.left + cmp.data.counts.right === 0 ? (
        <Card><EmptyState title={t("compareEmpty")} description={t("compareEmptyBody")} /></Card>
      ) : (
        <CompareBody
          name={name}
          id={id}
          tz={tz}
          locale={locale}
          comparison={cmp.data}
          diffs={diffs}
          rows={unmatched(cmp.data, here.data?.events ?? [], main.data?.events ?? [])}
          types={types.data}
        />
      )}
    </>
  );
}

function CompareBody({ name, id, tz, locale, comparison: c, diffs, rows, types }: {
  name: string;
  id: string;
  tz: string;
  locale: string;
  comparison: NonNullable<ReturnType<typeof useCompare>["data"]>;
  diffs: Record<string, number[]>;
  rows: ReturnType<typeof unmatched>;
  types: Parameters<typeof typeInfo>[0];
}) {
  const t = useT(pickerMessages);
  const m = typeAgreement(c.types);
  const appBase = useAppBase();
  const phases = [...new Set([...Object.keys(c.picks), ...Object.keys(diffs)])].sort();
  return (
    <>
      <div className="mb-[var(--d-gap)] grid gap-[var(--d-gap)] xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="p-[min(1rem,var(--d-pad))]">
          <ProportionBar
            label={t("countsLabel")}
            items={[
              { key: "both", label: t("countBoth"), count: c.counts.both, tone: "ok" },
              { key: "here", label: t("countOnlyHere", { name }), count: c.counts.only_left, tone: "warn" },
              { key: "main", label: t("countOnlyMain"), count: c.counts.only_right, tone: "info" },
            ]}
          />
        </Card>
        <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
          <StatTile label={t("agreementTile")} value={m.n ? percent(m.agree / m.n) : "–"} hint={t("agreementOfMatched", { agree: formatNumber(m.agree), n: formatNumber(m.n) })} tone={m.n && m.agree / m.n < 0.7 ? "warn" : undefined} />
          <StatTile label={t("countBoth")} value={formatNumber(c.counts.both)} hint={`${formatNumber(c.counts.left)} / ${formatNumber(c.counts.right)}`} />
        </div>
      </div>

      <div className="grid gap-[var(--d-gap)] xl:grid-cols-2">
        <Card>
          <CardHeader title={t("typeMatrixTitle")} description={t("typeMatrixDescription")} />
          <div className="overflow-x-auto p-[min(1rem,var(--d-pad))]">
            {m.n === 0 ? (
              <p className="text-sm text-fg-muted">{t("compareEmptyBody")}</p>
            ) : (
              <ConfusionMatrix
                rows={m.rows}
                cols={m.cols}
                counts={m.counts}
                types={types}
                locale={locale}
                label={t("typeMatrixLabel", { n: m.n })}
                corner={`${t("hereType")} ↓ / ${t("mainType")} →`}
                cellTitle={(row, col, count, pct) => t("typeMatrixCell", { row, col, count, pct })}
              />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title={t("pickDiffTitle")} description={t("pickDiffDescription")} />
          <div className="flex flex-col gap-[min(1.25rem,var(--d-gap-l))] p-[min(1rem,var(--d-pad))]">
            {phases.length === 0 && <p className="text-sm text-fg-muted">{t("pickDiffNone")}</p>}
            {phases.map((phase) => (
              <PhaseDistribution key={phase} phase={phase} values={diffs[phase] ?? []} stats={c.picks[phase]} />
            ))}
          </div>
        </Card>
      </div>

      <Card className="mt-[var(--d-gap)]">
        <CardHeader title={t("unmatchedTitle")} description={rows.length ? formatNumber(rows.length) : undefined} />
        {rows.length === 0 ? (
          <EmptyState title={t("unmatchedEmpty")} description="" tone="ok" />
        ) : (
          <div className="overflow-x-auto">
            <Table label={t("unmatchedTitle")}>
              <thead>
                <tr>
                  <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
                  <Th>{t("colType")}</Th>
                  <Th>{t("colWhere")}</Th>
                  <Th>{t("colEvent")}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, UNMATCHED_SHOWN).map((r) => {
                  const inCat = r.where === "here" ? id : MAIN;
                  const other = r.where === "here" ? MAIN : id;
                  const day = r.time ? zonedDate(Date.parse(r.time), tz) : null;
                  const info = r.type ? typeInfo(types, r.type, locale) : null;
                  return (
                    <tr key={`${r.where}-${r.id}`}>
                      <Td><span className="font-mono text-xs tabular-nums">{r.time ? localTime(r.time, tz) : "–"}</span></Td>
                      <Td>{r.type && info ? <TypePill code={r.type} color={info.color} title={info.name} /> : "–"}</Td>
                      <Td>{r.where === "here" ? t("countOnlyHere", { name }) : t("countOnlyMain")}</Td>
                      <Td>
                        <span className="flex flex-wrap gap-x-[var(--d-gap-s)] gap-y-1 text-sm">
                          <Link to={eventHref(appBase, inCat, r.id)} className="font-medium text-link hover:underline">
                            {t("openInCatalogue", { name: inCat === MAIN ? t("officialName") : name })}
                          </Link>
                          {day && (
                            <Link to={`${appBase}/events?${new URLSearchParams({ ...(other === MAIN ? {} : { catalogue: other }), from: day, to: day })}`} className="text-link hover:underline">
                              {t("dayInCatalogue", { name: other === MAIN ? t("officialName") : name })}
                            </Link>
                          )}
                        </span>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </>
  );
}

function PhaseDistribution({ phase, values, stats }: { phase: string; values: number[]; stats?: { count: number; median_s: number; median_abs_s: number; p90_abs_s: number } }) {
  const t = useT(pickerMessages);
  const bins = histogram(values);
  const box = boxStats(values);
  const count = stats?.count ?? values.length;
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 2 });
  return (
    <section aria-label={t("pickDiffLabel", { phase, count })}>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-fg">{phase}</h3>
        {stats && <span className="text-xs tabular-nums text-fg-muted">{t("pickDiffStats", { median: fmt(stats.median_s), mad: fmt(stats.median_abs_s), p90: fmt(stats.p90_abs_s) })}</span>}
      </div>
      {bins.length > 0 ? <Histogram bins={bins} box={box} label={t("pickDiffLabel", { phase, count })} /> : !stats && <p className="text-sm text-fg-muted">{t("pickDiffNone")}</p>}
    </section>
  );
}

function Histogram({ bins, box, label }: { bins: Bin[]; box: ReturnType<typeof boxStats>; label: string }) {
  const t = useT(pickerMessages);
  const W = 320;
  const H = 72;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const lo = bins[0]!.from;
  const hi = bins[bins.length - 1]!.to;
  const x = (v: number) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * W;
  const bw = W / bins.length;
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 2 });
  return (
    <figure>
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H + 30}`} className="h-auto w-full max-w-xl text-fg-muted">
        {bins.map((b, i) => (
          <rect key={i} x={i * bw + 0.5} width={Math.max(1, bw - 1)} y={H - (b.count / max) * H} height={(b.count / max) * H} rx={1} className="fill-accent/70">
            <title>{t("histogramBin", { from: fmt(b.from), to: fmt(b.to), count: b.count })}</title>
          </rect>
        ))}
        <line x1={x(0)} x2={x(0)} y1={0} y2={H} className="stroke-fg" strokeDasharray="2 2" />
        {box && (
          <g className="stroke-fg">
            <line x1={x(box.p05)} x2={x(box.p95)} y1={H + 9} y2={H + 9} />
            <rect x={x(box.q1)} width={Math.max(1, x(box.q3) - x(box.q1))} y={H + 4} height={10} className="fill-surface" />
            <line x1={x(box.median)} x2={x(box.median)} y1={H + 3} y2={H + 15} strokeWidth={2} />
          </g>
        )}
        <text x={0} y={H + 28} fontSize={8} className="fill-current">{fmt(lo)} s</text>
        <text x={x(0)} y={H + 28} textAnchor="middle" fontSize={8} className="fill-current">0</text>
        <text x={W} y={H + 28} textAnchor="end" fontSize={8} className="fill-current">+{fmt(hi)} s</text>
      </svg>
    </figure>
  );
}
