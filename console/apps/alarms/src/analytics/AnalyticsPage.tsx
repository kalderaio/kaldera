import { useState } from "react";
import { Link } from "react-router";
import { Activity, Gauge, Timer, Waves } from "lucide-react";
import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import { BarList, ErrorState, Loading, StatTile, Tabs } from "@openkaldera/ui";
import { useAnalytics } from "../api/client";
import { SEVERITIES, type Analytics } from "../api/schemas";
import { AlarmsFrame, useAT } from "../shared/frame";
import { dayHhmm, SEV, SeverityBadge, sourceLabel, subjectText } from "../shared/ui";

type Days = "1" | "7" | "30";

export function AnalyticsPage() {
  const t = useAT();
  const [days, setDays] = useState<Days>("7");
  const q = useAnalytics(Number(days));
  return (
    <AlarmsFrame title={t("analyticsTitle")} description={t("analyticsDescription")}>
      <div className="flex flex-col gap-6">
        <Tabs label={t("periodLabel")} value={days} onChange={setDays} tabs={[{ id: "1", label: t("period1") }, { id: "7", label: t("period7") }, { id: "30", label: t("period30") }]} />
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? <Loading label={t("loading")} /> : <Report a={q.data} />}
      </div>
    </AlarmsFrame>
  );
}

function Report({ a }: { a: Analytics }) {
  const t = useAT();
  const manageable = a.benchmarks.manageable_per_hour ?? 6;
  const pctAck = a.acknowledged ? Math.round((a.acknowledged_within_10m / a.acknowledged) * 100) : null;
  return (
    <>
      <section aria-label={t("kpiLabel")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={Activity} label={t("kpiPerHour")} value={formatNumber(a.per_hour, { maximumFractionDigits: 2 })} hint={t("kpiPerHourHint", { n: manageable, total: a.total })} tone={a.per_hour > manageable ? "bad" : "ok"} />
        <StatTile icon={Gauge} label={t("kpiPeak")} value={String(a.peak_hour)} hint={t("kpiPeakHint", { n: a.flood_hours })} tone={a.flood_hours ? "warn" : "neutral"} />
        <StatTile icon={Timer} label={t("kpiMtta")} value={a.mean_minutes_to_acknowledge === null ? "—" : t("minutesShort", { n: formatNumber(a.mean_minutes_to_acknowledge, { maximumFractionDigits: 1 }) })} hint={pctAck === null ? t("kpiNoAcks") : t("kpiAckWithin", { n: pctAck })} />
        <StatTile icon={Waves} label={t("kpiStanding")} value={String(a.standing.length)} hint={t("kpiStandingHint", { n: a.benchmarks.standing_hours ?? 24 })} tone={a.standing.length ? "warn" : "ok"} />
      </section>
      <HourBars a={a} manageable={manageable} flood={a.benchmarks.flood_per_hour ?? 10} />
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Chattering a={a} />
        <div className="flex min-w-0 flex-col gap-6">
          <Standing a={a} />
          <section aria-labelledby="an-src" className="rounded-xl border border-line bg-surface p-4 shadow-card">
            <h2 id="an-src" className="type-heading mb-3 text-fg">{t("bySourceTitle")}</h2>
            {a.total === 0 ? <p className="text-sm text-fg-muted">{t("noAlarmsPeriod")}</p> : (
              <BarList label={t("bySourceTitle")} items={Object.entries(a.by_source).map(([k, n]) => ({ key: k, label: sourceLabel(t, k), count: n }))} />
            )}
          </section>
        </div>
      </div>
    </>
  );
}

/** Alarms raised per hour, stacked by priority, against the manageable rate and the flood line. */
function HourBars({ a, manageable, flood }: { a: Analytics; manageable: number; flood: number }) {
  const t = useAT();
  const W = 960;
  const H = 180;
  const P = { l: 28, r: 8, t: 10, b: 22 };
  const max = Math.max(flood + 2, ...a.hours.map((h) => h.count));
  const bw = (W - P.l - P.r) / Math.max(1, a.hours.length);
  const y = (v: number) => P.t + (H - P.t - P.b) * (1 - v / max);
  const ticks = a.hours.filter((_, i) => i % Math.max(1, Math.round(a.hours.length / 8)) === 0);
  return (
    <section aria-labelledby="an-hours" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="an-hours" className="type-heading text-fg">{t("hoursTitle")}</h2>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
          {SEVERITIES.map((s) => (
            <li key={s} className="inline-flex items-center gap-1"><span aria-hidden className="size-3 rounded-sm" style={{ background: SEV[s].stroke }} />{t(SEV[s].key)}</li>
          ))}
          <li className="inline-flex items-center gap-1"><span aria-hidden className="h-0 w-4 border-t-2 border-dashed border-ok" />{t("lineManageable", { n: manageable })}</li>
          <li className="inline-flex items-center gap-1"><span aria-hidden className="h-0 w-4 border-t-2 border-dashed border-bad" />{t("lineFlood", { n: flood })}</li>
        </ul>
      </div>
      <svg role="img" aria-label={t("hoursLabel", { total: a.total, peak: a.peak_hour, floods: a.flood_hours })} viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" preserveAspectRatio="none">
        {[0, Math.round(max / 2), max].map((v) => (
          <g key={v}>
            <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {a.hours.map((h, i) => {
          let acc = 0;
          return (
            <g key={h.hour}>
              {SEVERITIES.map((s) => {
                const n = h.by_severity[s] ?? 0;
                if (!n) return null;
                const y0 = y(acc);
                acc += n;
                return <rect key={s} x={P.l + i * bw + bw * 0.1} width={Math.max(1, bw * 0.8)} y={y(acc)} height={y0 - y(acc)} fill={SEV[s].stroke} />;
              })}
            </g>
          );
        })}
        <line x1={P.l} x2={W - P.r} y1={y(manageable)} y2={y(manageable)} stroke="var(--c-ok)" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        <line x1={P.l} x2={W - P.r} y1={y(flood)} y2={y(flood)} stroke="var(--c-bad)" strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      </svg>
      <div aria-hidden className="relative mt-1 h-4 text-xs text-fg-muted">
        {ticks.map((h) => (
          <span key={h.hour} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((P.l + a.hours.indexOf(h) * bw + bw / 2) / W) * 100}%` }}>
            {formatDateTime(h.hour, a.days === 1 ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { day: "numeric", month: "short" })}
          </span>
        ))}
      </div>
    </section>
  );
}

function Chattering({ a }: { a: Analytics }) {
  const t = useAT();
  const max = Math.max(1, ...a.chattering.map((c) => c.raises));
  return (
    <section aria-labelledby="an-chat" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <h2 id="an-chat" className="type-heading text-fg">{t("chatterTitle")}</h2>
      <p className="mb-3 text-xs text-fg-muted">{t("chatterBody", { n: a.benchmarks.chatter_raises ?? 3 })}</p>
      {a.chattering.length === 0 ? <p className="text-sm text-ok">{t("noChatter")}</p> : (
        <ol className="flex flex-col gap-2">
          {a.chattering.map((c) => (
            <li key={c.dedup_key} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <SeverityBadge severity={c.severity} compact />
                <Link to={`/alarms/a/${encodeURIComponent(c.alarm_id)}`} className="min-w-0 flex-1 truncate text-sm text-fg hover:underline">{c.title}</Link>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-fg">{t("raisesN", { n: c.raises })}</span>
              </div>
              <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                <span className="block h-full rounded-full" style={{ width: `${(c.raises / max) * 100}%`, background: SEV[c.severity].stroke }} />
              </div>
              <span className="text-xs text-fg-muted">{sourceLabel(t, c.source)} · {subjectText(t, c.subject)} · {t("lastAt", { time: formatDateTime(c.last, dayHhmm) })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Standing({ a }: { a: Analytics }) {
  const t = useAT();
  return (
    <section aria-labelledby="an-stand" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <h2 id="an-stand" className="type-heading text-fg">{t("standingTitle")}</h2>
      <p className="mb-3 text-xs text-fg-muted">{t("standingBody", { n: a.benchmarks.standing_hours ?? 24 })}</p>
      {a.standing.length === 0 ? <p className="text-sm text-ok">{t("noStanding")}</p> : (
        <ol className="flex flex-col divide-y divide-line">
          {a.standing.map((s) => (
            <li key={s.alarm_id} className="flex items-center gap-3 py-2">
              <SeverityBadge severity={s.severity} compact />
              <div className="min-w-0 flex-1">
                <Link to={`/alarms/a/${encodeURIComponent(s.alarm_id)}`} className="block truncate text-sm text-fg hover:underline">{s.title}</Link>
                <span className="text-xs text-fg-muted">{sourceLabel(t, s.source)}{s.shelved && ` · ${t("stateShelved")}`}</span>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-warn">{t("hoursShort", { n: Math.floor(s.hours) })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
