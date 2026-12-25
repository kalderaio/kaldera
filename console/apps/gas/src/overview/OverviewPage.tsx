import { Link } from "react-router";
import { Activity, FlaskConical, Wind, Gauge } from "lucide-react";
import { formatRelative } from "@openkaldera/app-sdk";
import { ErrorState, Flashbar, Loading, StatTile, useNow, EmptyState } from "@openkaldera/ui";
import { useDailyFlux, useInstruments, useOverview, useTrends } from "../api/client";
import type { Alarm, Instrument, InstrumentState, Overview } from "../api/schemas";
import { GasPage, useGT, useVolcano } from "../shared/frame";
import { INSTRUMENT_STATE_COLOR, LevelBadge, num, Panel, ratio, SampleBadge, td } from "../shared/ui";
import { PlumeLegend, PlumeMap } from "../visual/PlumeMap";
import { TimeStack } from "../visual/TimeStack";

export function OverviewPage() {
  const t = useGT();
  const { volcano } = useVolcano();
  const o = useOverview(volcano?.id ?? null);
  const ins = useInstruments(volcano?.id ?? null);
  const now = useNow(30_000);
  const body = (() => {
    if (o.error || ins.error) return <ErrorState error={o.error ?? ins.error} onRetry={() => { void o.refetch(); void ins.refetch(); }} />;
    if (!o.data || !ins.data || !volcano) return <Loading label={t("loading")} />;
    if (ins.data.length === 0) return <EmptyState title={t("noInstruments")} description={t("noInstrumentsBody")} headingLevel={2} action={<Link to="/gas/settings" className="text-link hover:underline">{t("openSettings")}</Link>} />;
    return (
      <div className="flex flex-col gap-[var(--d-gap-l)]">
        <AlarmStrip alarms={o.data.alarms} now={now} />
        <Tiles o={o.data} />
        <div className="grid items-start gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Panel id="gs-plume" title={t("plumeTitle")} actions={o.data.plume ? <span className="text-xs text-fg-muted">{t("asOf", { when: formatRelative(o.data.plume.at, now) })}</span> : undefined}>
            <PlumeMap volcano={volcano} instruments={ins.data} overview={o.data} />
            <div className="mt-[var(--d-gap-s)]"><PlumeLegend /></div>
          </Panel>
          <div className="flex min-w-0 flex-col gap-[var(--d-gap-l)]">
            <Panel id="gs-instruments" title={t("instrumentsTitle")}>
              <ul className="flex flex-col divide-y divide-line">
                {ins.data.map((i) => <InstrumentRow key={i.id} i={i} st={o.data!.instruments.find((s) => s.instrument_id === i.id)} now={now} />)}
              </ul>
            </Panel>
            <Month volcano={volcano.id} o={o.data} />
          </div>
        </div>
      </div>
    );
  })();
  return <GasPage title={t("overviewTitle")} description={volcano ? t("overviewDescription", { volcano: volcano.name }) : undefined}>{body}</GasPage>;
}

export function AlarmStrip({ alarms, now }: { alarms: Alarm[]; now: number }) {
  const t = useGT();
  if (alarms.length === 0) return <Flashbar tone="ok" title={t("allQuiet")}>{t("allQuietBody")}</Flashbar>;
  return (
    <section aria-label={t("alarmsNow")} className="grid gap-[var(--d-gap-s)] lg:grid-cols-2">
      {alarms.map((a) => (
        <div key={a.id} className={`flex flex-col gap-1 rounded-xl border-2 bg-surface p-[min(1rem,var(--d-pad))] shadow-card ${a.level === "warning" ? "border-bad" : "border-warn"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-subheading text-fg">{t(`ak_${a.kind}`)}</h2>
            <LevelBadge level={a.level} />
            <span className="ms-auto text-xs text-fg-muted">{t("since", { when: formatRelative(a.since, now) })}</span>
          </div>
          <p className="text-sm text-fg">
            {a.kind === "so2_flux" ? t("alarmFlux", { value: num(a.value), threshold: num(a.threshold) }) : t("alarmRatio", { value: num(a.value, 2), threshold: num(a.threshold, 2), baseline: a.baseline === null ? "—" : num(a.baseline, 2) })}
          </p>
          <p className="text-xs text-fg-muted">{t("alarmRouted")}</p>
        </div>
      ))}
    </section>
  );
}

function Tiles({ o }: { o: Overview }) {
  const t = useGT();
  const latestRatio = o.instruments.map((s) => s.reading).filter((r) => r && r.quality !== "poor" && r.co2_so2 !== null).sort((a, b) => b!.at.localeCompare(a!.at))[0];
  const fluxAlarm = o.alarms.find((a) => a.kind === "so2_flux");
  const ratioAlarm = o.alarms.find((a) => a.kind === "co2_so2");
  return (
    <section aria-label={t("tilesLabel")} className="grid grid-cols-2 gap-[var(--d-gap-s)] lg:grid-cols-4">
      <StatTile icon={Wind} label={t("tileFluxNow")} value={o.plume ? td(o.plume.flux_t_d) : "—"} hint={o.plume ? t("tileFluxNowHint", { err: num(o.plume.flux_err_t_d) }) : t("noGoodScan")}
        tone={fluxAlarm ? (fluxAlarm.level === "warning" ? "bad" : "warn") : "neutral"} />
      <StatTile icon={Gauge} label={t("tileToday")} value={o.today.mean_t_d === null ? "—" : td(o.today.mean_t_d)} hint={t("tileTodayHint", { n: o.today.used, y: o.yesterday.mean_t_d === null ? "—" : num(o.yesterday.mean_t_d) })} />
      <StatTile icon={Activity} label={t("tileRatio")} value={ratio(latestRatio?.co2_so2 ?? null, 1)} hint={ratioAlarm?.baseline ? t("tileRatioHint", { b: num(ratioAlarm.baseline, 1) }) : t("tileRatioNone")}
        tone={ratioAlarm ? "warn" : "neutral"} />
      <StatTile icon={FlaskConical} label={t("tilePending")} value={String(o.samples_pending)} hint={<Link to="/gas/campaigns" className="text-link hover:underline">{t("tilePendingHint")}</Link>} />
    </section>
  );
}

function InstrumentRow({ i, st, now }: { i: Instrument; st?: InstrumentState; now: number }) {
  const t = useGT();
  const to = i.kind === "multigas" ? `/gas/multigas?instrument=${i.id}` : i.kind === "scanning_doas" ? `/gas/doas?instrument=${i.id}` : "/gas/doas?tab=traverses";
  const state = st?.state ?? "offline";
  return (
    <li className="flex items-start gap-[var(--d-gap-s)] py-2.5">
      <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: INSTRUMENT_STATE_COLOR[state] }} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={to} className="type-subheading text-fg hover:underline">{i.display_name}</Link>
          <span className="text-xs text-fg-muted">{t(`kind_${i.kind}`)}</span>
          {i.origin === "sample" && <SampleBadge />}
        </div>
        <p className="text-sm text-fg-muted">
          {t(`is_${state}`)}
          {st?.last_at ? ` · ${formatRelative(st.last_at, now)}` : ""}
          {st?.scan ? ` · ${td(st.scan.flux_t_d)}` : ""}
          {st?.reading ? ` · ${t("co2so2Short", { v: ratio(st.reading.co2_so2, 1) })}` : ""}
        </p>
      </div>
    </li>
  );
}

function Month({ volcano, o }: { volcano: string; o: Overview }) {
  const t = useGT();
  const daily = useDailyFlux(volcano, 30);
  const tr = useTrends(volcano, 30);
  if (!daily.data) return <Loading label={t("loading")} />;
  const days = daily.data.map((d) => d.day);
  const co2 = tr.data?.ratios.co2_so2;
  return (
    <Panel id="gs-month" title={t("monthTitle")} actions={<Link to="/gas/trends" className="text-sm text-link hover:underline">{t("openTrends")}</Link>}>
      <TimeStack label={t("monthTitle")} days={days} panels={[
        { id: "flux", kind: "bars", label: t("so2Flux"), unit: "t/d", color: "var(--gs-so2)", values: daily.data.map((d) => d.mean_t_d), err: daily.data.map((d) => d.err_t_d), dots: daily.data.map((d) => d.traverse_t_d),
          thresholds: [{ value: o.thresholds.flux_watch_t_d, label: t("level_watch"), tone: "warn" }, { value: o.thresholds.flux_warning_t_d, label: t("level_warning"), tone: "bad" }] },
        ...(co2 ? [{ id: "co2", kind: "line" as const, label: "CO₂/SO₂", unit: "", color: "var(--gs-co2)", values: co2.map((d) => d.median), lo: co2.map((d) => d.min), hi: co2.map((d) => d.max), digits: 1 }] : []),
      ]} />
      <p className="mt-2 text-xs text-fg-muted">{t("monthKey")}</p>
    </Panel>
  );
}
