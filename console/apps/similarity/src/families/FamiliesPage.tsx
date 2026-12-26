import { displayZone, zoneName } from "@openkaldera/app-sdk";
import { useState } from "react";
import { Link } from "react-router";
import { Activity, AudioWaveform, BellRing, Layers, Repeat } from "lucide-react";
import { EmptyState, ErrorState, Flashbar, Loading, Select, StatTile } from "@openkaldera/ui";
import { useAlarms, useFamilies, useSummary } from "../api/client";
import type { Alarm, FamilySummary, Summary } from "../api/schemas";
import { familyName, num, short, SimPage, useST, useVolcano } from "../shared/frame";
import { FamilyTimeline } from "../visual/FamilyTimeline";

const SPANS = [1, 7, 30, 90] as const;

export function FamiliesPage() {
  const t = useST();
  const { volcano } = useVolcano();
  const [days, setDays] = useState<number | null>(null);
  const start = days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
  const sum = useSummary(volcano?.id ?? null);
  const fams = useFamilies(volcano?.id ?? null, start);
  const al = useAlarms(volcano?.id ?? null);
  const body = (() => {
    if (sum.error || fams.error) return <ErrorState error={sum.error ?? fams.error} onRetry={() => { void sum.refetch(); void fams.refetch(); }} />;
    if (!sum.data || !fams.data || !volcano) return <Loading label={t("loading")} />;
    if (!sum.data.enabled) return <EmptyState title={t("offTitle")} description={t("offBody", { volcano: volcano.display_name })} headingLevel={2} action={<Link to="/settings/volcanoes?section=repeating" className="text-link hover:underline">{t("openSettings")}</Link>} />;
    const f = fams.data;
    return (
      <div className="flex flex-col gap-[var(--d-gap)]">
        <AlarmStrip alarms={al.data?.alarms ?? []} families={f.families} volcano={volcano.id} />
        <Tiles s={sum.data} unclustered={f.unclustered} />
        <section aria-labelledby="sm-timeline" className="min-w-0 rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))] shadow-card">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="sm-timeline" className="type-heading text-fg">
              {t("timelineTitle")}
            </h2>
            <span className="text-xs text-fg-muted">{t("timelineSpan", { start: short(f.start), end: short(f.end), zone: zoneName(displayZone()) })}</span>
          </div>
          {f.families.length === 0 ? (
            <p className="py-[var(--d-gap-l)] text-center text-sm text-fg-muted">{t("noFamilies", { cc: num(sum.data.settings.cc_threshold, 2) })}</p>
          ) : (
            <FamilyTimeline families={f.families} detections={f.detections} start={f.start} end={f.end} volcano={volcano.id} />
          )}
        </section>
        {f.families.length > 0 && <FamilyTable families={f.families} volcano={volcano.id} />}
        <p className="text-xs text-fg-muted">{t("linkRule", { cc: num(sum.data.settings.cc_threshold, 2), n: sum.data.settings.min_stations, stations: sum.data.settings.stations.join(", "), lo: sum.data.settings.band_hz[0], hi: sum.data.settings.band_hz[1] })}</p>
      </div>
    );
  })();
  return (
    <SimPage
      title={t("familiesTitle")}
      description={volcano ? t("familiesDescription", { volcano: volcano.display_name }) : undefined}
      actions={
        <Select
          aria-label={t("span")}
          width="auto"
          value={String(days ?? "")}
          onChange={(e) => setDays(e.target.value ? Number(e.target.value) : null)}
          options={[{ value: "", label: t("spanLookback") }, ...SPANS.map((d) => ({ value: String(d), label: t("spanDays", { n: d }) }))]}
        />
      }
    >
      {body}
    </SimPage>
  );
}

function AlarmStrip({ alarms, families, volcano }: { alarms: Alarm[]; families: FamilySummary[]; volcano: string }) {
  const t = useST();
  if (alarms.length === 0) return null;
  return (
    <section aria-label={t("alarmsNow")} className="grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">
      {alarms.map((a) => {
        const f = families.find((x) => x.id === a.family_id);
        return (
          <Flashbar key={a.id} tone="warn" title={t("alarmTitle", { name: f ? familyName(f) : a.family_id })}>
            <span>{t("alarmBody", { n: a.value, h: a.window_h, base: num(a.baseline, 1), thr: num(a.threshold, 1) })} </span>
            <Link to={`/similarity/families/${encodeURIComponent(a.family_id)}?volcano=${encodeURIComponent(volcano)}`} className="text-link hover:underline">
              {t("openFamily")}
            </Link>
          </Flashbar>
        );
      })}
    </section>
  );
}

function Tiles({ s, unclustered }: { s: Summary; unclustered: number }) {
  const t = useST();
  const share = s.events ? Math.round((100 * s.in_families) / s.events) : 0;
  return (
    <section aria-label={t("tilesLabel")} className="grid grid-cols-2 gap-[var(--d-gap-s)] md:grid-cols-3 xl:grid-cols-5">
      <StatTile icon={Repeat} label={t("tileFamilies")} value={String(s.families)} hint={t("tileFamiliesHint", { cc: num(s.settings.cc_threshold, 2) })} />
      <StatTile icon={Layers} label={t("tileInFamilies")} value={`${share}%`} hint={t("tileInFamiliesHint", { n: s.in_families, total: s.events, single: unclustered })} />
      <StatTile icon={AudioWaveform} label={t("tileTemplates")} value={String(s.active_templates)} hint={t("tileTemplatesHint", { n: s.templates })} />
      <StatTile icon={Activity} label={t("tileDetections")} value={String(s.detections_24h)} hint={s.continuous?.cursor ? t("tileDetectionsHint", { when: short(s.continuous.cursor) }) : t("tileDetectionsIdle")} />
      <StatTile icon={BellRing} label={t("tileAlarms")} value={String(s.alarms)} tone={s.alarms ? "warn" : "neutral"} hint={t("tileAlarmsHint", { f: num(s.settings.alarm.factor, 1), h: s.settings.alarm.window_h })} />
    </section>
  );
}

function FamilyTable({ families, volcano }: { families: FamilySummary[]; volcano: string }) {
  const t = useST();
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
      <table className="w-full text-sm">
        <caption className="sr-only">{t("familyTable")}</caption>
        <thead className="border-b border-line text-xs text-fg-muted">
          <tr>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-normal">{t("colFamily")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-end font-normal">{t("colSize")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-normal">{t("colFirst")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-normal">{t("colLast")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-end font-normal">{t("colMeanCc")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-normal">{t("colMagnitude")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-normal">{t("colTypes")}</th>
            <th className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-end font-normal">{t("colRecent")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {families.map((f) => (
            <tr key={f.id}>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1">
                <Link to={`/similarity/families/${encodeURIComponent(f.id)}?volcano=${encodeURIComponent(volcano)}`} className="text-link hover:underline">
                  {familyName(f)}
                </Link>
              </td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums">{f.size}</td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 whitespace-nowrap">{f.first ? short(f.first) : "—"}</td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 whitespace-nowrap">{f.last ? short(f.last) : "—"}</td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums">{num(f.mean_cc, 2)}</td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 tabular-nums whitespace-nowrap">{f.magnitude ? `${num(f.magnitude.min, 1)} – ${num(f.magnitude.max, 1)}` : "—"}</td>
              <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-xs">{Object.entries(f.types).map(([k, v]) => `${k} ${v}`).join(", ")}</td>
              <td className={`px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums ${f.rate?.firing ? "font-semibold text-warn" : ""}`}>{f.rate ? `${f.rate.recent} / ${num(f.rate.threshold, 0)}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
