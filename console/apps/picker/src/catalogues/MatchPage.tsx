/** Two catalogues matched by origin time, epicentral distance and magnitude: where and when they agree, and what one lacks. */
import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import { Card, CardHeader, EmptyState, ErrorState, Field, linkButtonClass, Loading, PageHeader, ProportionBar, Select, StatTile } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { DEFAULT_TOLERANCE, MAIN, summitOf, useCatalogueDoc, useCatalogueRights, useCatalogues, useMatch, useVolcanoes, type Catalogue, type EventPoint, type Matching } from "../api";
import { pickerMessages } from "../messages";
import { DateRangePicker } from "../shared/range/DateRangePicker";
import type { Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { formatMagnitude, localTime } from "../shared/util";
import { catalogueName, KindBadge } from "./CatalogueSwitcher";
import { volcanoesOf } from "./current";
import { eventHref } from "./EventCatalogue";
import { MatchMap } from "./MatchMap";
import { MatchTimeline } from "./MatchTimeline";
import { matchingDrawing, pairedKeys, parseTolerance, toleranceForm } from "./matchData";
import { ToleranceFields } from "./SourceFields";
import { useAppBase } from "./useCurrentCatalogue";

const PRESETS: Preset[] = [
  { id: "7d", days: 7, label: "range7d" },
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
  { id: "365d", days: 365, label: "range365d" },
];
const MAX_DAYS = 366;
const ROWS_SHOWN = 300;

export function MatchPage() {
  const t = useT(pickerMessages);
  const { id = "" } = useParams();
  const doc = useCatalogueDoc(id);
  if (doc.isPending) return <Loading label={t("loading")} />;
  if (doc.isError) {
    return (doc.error as { status?: number }).status === 404 ? (
      <EmptyState headingLevel={1} title={t("catalogueNotFound")} description={t("catalogueNotFoundBody")} />
    ) : (
      <ErrorState error={doc.error} onRetry={() => doc.refetch()} />
    );
  }
  return <MatchBody c={doc.data} />;
}


function MatchBody({ c }: { c: Catalogue }) {
  const t = useT(pickerMessages);
  const [params, setParams] = useSearchParams();
  const volcanoes = useVolcanoes();
  const catalogues = useCatalogues();
  const rights = useCatalogueRights(c);
  const covered = volcanoesOf(volcanoes.data, c);
  const volcano = covered.find((v) => v.id === params.get("volcano")) ?? covered[0] ?? null;
  const tz = useDisplayZone(volcano?.timezone);
  const { range, setPreset, setCustom } = useDateRange({ presets: PRESETS, defaultId: "30d", maxDays: MAX_DAYS, tz });
  const others = (catalogues.data ?? []).filter((x) => x.id !== c.id && !x.archived_at);
  const withId = params.get("with") || (c.id === MAIN ? (others[0]?.id ?? "") : MAIN);
  const other = others.find((x) => x.id === withId) ?? { id: withId, display_name: withId };
  const [tolerance, setTolerance] = useState(() => toleranceForm(c.settings.match ?? DEFAULT_TOLERANCE));
  const match = parseTolerance(tolerance);
  const ready = !!volcano && !!withId && withId !== c.id && !!match;
  const q = useMatch(ready ? { id: c.id, with: withId, volcano: volcano!.id, start: range.start, end: range.end, match: match! } : null);
  const name = catalogueName(t, c);
  const otherName = catalogueName(t, other);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const withOptions = (others.some((x) => x.id === withId) || !withId ? others : [other, ...others]).map((x) => ({ value: x.id, label: catalogueName(t, x) }));

  return (
    <>
      <PageHeader
        title={t("extMatchTitle", { name, other: otherName })}
        description={t("extMatchDescription")}
        actions={
          <>
            <KindBadge kind={c.kind} agency={c.settings.source?.agency} />
            {c.kind === "external" && rights.review && <Link to="../import" relative="path" className={linkButtonClass()}>{t("extImportAction")}</Link>}
            {c.kind !== "external" && c.id !== MAIN && <Link to="../compare" relative="path" className={linkButtonClass()}>{t("extByPicks")}</Link>}
            <Link to=".." relative="path" className={linkButtonClass()}>{t("extBackToCatalogue")}</Link>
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
        <Field label={t("extCompareWith")}>
          <Select width="auto" value={withId} onChange={(e) => set("with", e.target.value === MAIN && c.id !== MAIN ? "" : e.target.value)} options={withOptions} />
        </Field>
        <div className="w-80">
          <ToleranceFields value={tolerance} onChange={setTolerance} />
        </div>
      </div>
      {!withId || withId === c.id ? (
        <Card><EmptyState title={t("compareEmpty")} description={t("compareMainSelf")} /></Card>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading label={t("loading")} />
      ) : q.data.counts.left + q.data.counts.right === 0 ? (
        <Card><EmptyState title={t("compareEmpty")} description={t("compareEmptyBody")} /></Card>
      ) : (
        <MatchResult m={q.data} c={c} withId={withId} name={name} otherName={otherName} tz={tz} summit={summitOf(volcano, [])} />
      )}
    </>
  );
}

const fmt = (v: number | null, digits = 1) => (v == null ? "–" : formatNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const mag = (e: EventPoint | undefined) => (e?.magnitude == null ? "–" : `${formatMagnitude(e.magnitude)} ${e.magnitude_type}`);
const th = "px-2 py-1.5 font-medium";

function MatchResult({ m, c, withId, name, otherName, tz, summit }: { m: Matching; c: Catalogue; withId: string; name: string; otherName: string; tz: string; summit: { latitude: number; longitude: number } | null }) {
  const t = useT(pickerMessages);
  const base = useAppBase();
  const drawing = useMemo(() => matchingDrawing(m), [m]);
  const paired = pairedKeys(drawing);
  const left = new Map(m.left.map((e) => [e.id, e]));
  const right = new Map(m.right.map((e) => [e.id, e]));
  const only = [
    ...m.left.filter((e) => !paired.left.has(e.id)).map((e) => ({ e, side: "left" as const })),
    ...m.right.filter((e) => !paired.right.has(e.id)).map((e) => ({ e, side: "right" as const })),
  ].sort((a, b) => b.e.time.localeCompare(a.e.time));
  const zone = zoneLabel(tz);
  return (
    <div className="flex flex-col gap-[var(--d-gap)]">
      <div className="grid gap-[var(--d-gap-s)] xl:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
        <Card className="p-[min(1rem,var(--d-pad))]">
          <ProportionBar
            label={t("countsLabel")}
            items={[
              { key: "both", label: t("countBoth"), count: m.counts.both, tone: "ok" },
              { key: "left", label: t("countOnlyHere", { name }), count: m.counts.only_left, tone: "warn" },
              { key: "right", label: t("countOnlyHere", { name: otherName }), count: m.counts.only_right, tone: "info" },
            ]}
          />
        </Card>
        <StatTile label={t("extMedianDt")} value={m.summary.median_dt_s == null ? "–" : `${fmt(m.summary.median_dt_s)} s`} hint={t("extWithin", { v: formatNumber(m.match.time_s), unit: "s" })} />
        <StatTile label={t("extMedianDistance")} value={m.summary.median_distance_km == null ? "–" : `${fmt(m.summary.median_distance_km)} km`} hint={t("extWithin", { v: formatNumber(m.match.distance_km), unit: "km" })} />
        <StatTile label={t("extMedianDmag")} value={fmt(m.summary.median_dmag, 2)} hint={t("extWithin", { v: formatNumber(m.match.magnitude), unit: "" })} />
      </div>
      <div className="grid items-start gap-[var(--d-gap)] xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <Card className="w-full max-w-xl p-[min(0.75rem,var(--d-pad))] xl:max-w-none">
          <MatchMap drawing={drawing} summit={summit} tz={tz} leftLabel={name} rightLabel={otherName} label={t("extMapLabel", { left: name, right: otherName, pairs: drawing.pairs.length })} />
        </Card>
        <div className="flex min-w-0 flex-col gap-[var(--d-gap)]">
          <Card className="p-[min(0.75rem,var(--d-pad))]">
            <MatchTimeline drawing={drawing} tz={tz} leftLabel={name} rightLabel={otherName} label={t("extTimelineLabel", { left: name, right: otherName, pairs: drawing.pairs.length })} />
          </Card>
          <Card>
            <CardHeader title={t("extPairsTitle")} description={formatNumber(m.pairs.length)} />
            <div className="max-h-[30rem] overflow-auto">
              <table aria-label={t("extPairsTitle")} className="w-full text-xs tabular-nums">
                <thead className="sticky top-0 bg-surface text-fg-muted">
                  <tr className="border-b border-line">
                    <th scope="col" className={`${th} text-start`}>{t("extColTimeIn", { name, zone })}</th>
                    <th scope="col" className={`${th} text-end`}>{t("extColMagnitude")}</th>
                    <th scope="col" className={`${th} text-end`}>{t("extColMagnitudeIn", { name: otherName })}</th>
                    <th scope="col" className={`${th} text-end`}>{t("extColDt")}</th>
                    <th scope="col" className={`${th} text-end`}>{t("extColDistance")}</th>
                    <th scope="col" className={`${th} text-end`}>{t("extColDmag")}</th>
                    <th scope="col" className={`${th} text-start`}>{t("colEvent")}</th>
                  </tr>
                </thead>
                <tbody>
                  {m.pairs.slice(0, ROWS_SHOWN).map((p) => {
                    const a = left.get(p.left);
                    const b = right.get(p.right);
                    return (
                      <tr key={`${p.left}-${p.right}`} className="border-b border-line last:border-0">
                        <td className="whitespace-nowrap px-2 py-1 font-mono">{a ? localTime(a.time, tz) : "–"}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-end">{mag(a)}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-end">{mag(b)}</td>
                        <td className="px-2 py-1 text-end">{fmt(p.dt_s)}</td>
                        <td className="px-2 py-1 text-end">{fmt(p.distance_km)}</td>
                        <td className="px-2 py-1 text-end">{fmt(p.dmag)}</td>
                        <td className="whitespace-nowrap px-2 py-1">
                          <Link to={eventHref(base, c.id, p.left)} className="text-link hover:underline">{name}</Link>
                          {" · "}
                          <Link to={eventHref(base, withId, p.right)} className="text-link hover:underline">{otherName}</Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {m.pairs.length > ROWS_SHOWN && <p className="border-t border-line px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-fg-muted">{t("extRowsShown", { shown: ROWS_SHOWN, total: m.pairs.length })}</p>}
          </Card>
        </div>
      </div>
      <Card>
        <CardHeader title={t("unmatchedTitle")} description={formatNumber(only.length)} />
        {only.length === 0 ? (
          <EmptyState title={t("unmatchedEmpty")} description="" tone="ok" />
        ) : (
          <div className="max-h-[30rem] overflow-auto">
            <table aria-label={t("unmatchedTitle")} className="w-full text-xs tabular-nums">
              <thead className="sticky top-0 bg-surface text-fg-muted">
                <tr className="border-b border-line">
                  <th scope="col" className={`${th} text-start`}>{t("colWhere")}</th>
                  <th scope="col" className={`${th} text-start`}>{t("colTime", { zone })}</th>
                  <th scope="col" className={`${th} text-end`}>{t("extColLat")}</th>
                  <th scope="col" className={`${th} text-end`}>{t("extColLon")}</th>
                  <th scope="col" className={`${th} text-end`}>{t("extColDepth")}</th>
                  <th scope="col" className={`${th} text-end`}>{t("extColMagnitude")}</th>
                  <th scope="col" className={`${th} text-start`}>{t("colEvent")}</th>
                </tr>
              </thead>
              <tbody>
                {only.slice(0, ROWS_SHOWN).map(({ e, side }) => (
                  <tr key={`${side}-${e.id}`} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-2 py-1 font-medium">
                      <span aria-hidden className={`me-1.5 inline-block size-2 ${side === "left" ? "rounded-full bg-accent" : "bg-teal"}`} />
                      {side === "left" ? name : otherName}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 font-mono">{localTime(e.time, tz)}</td>
                    <td className="px-2 py-1 text-end">{fmt(e.latitude, 4)}</td>
                    <td className="px-2 py-1 text-end">{fmt(e.longitude, 4)}</td>
                    <td className="px-2 py-1 text-end">{fmt(e.depth_km)}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-end">{mag(e)}</td>
                    <td className="px-2 py-1">
                      <Link to={eventHref(base, side === "left" ? c.id : withId, e.id)} className="text-link hover:underline">{t("openInCatalogue", { name: side === "left" ? name : otherName })}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {only.length > ROWS_SHOWN && <p className="border-t border-line px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-fg-muted">{t("extRowsShown", { shown: ROWS_SHOWN, total: only.length })}</p>}
      </Card>
    </div>
  );
}
