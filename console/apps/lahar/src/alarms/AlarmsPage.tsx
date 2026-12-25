import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { formatDateTime, formatRelative } from "@kalderaio/app-sdk";
import { EmptyState, ErrorState, Loading, Timeline, useNow, type TimelineLane } from "@kalderaio/ui";
import { useBroadcastRef } from "../api/broadcast";
import { SEVERITY, type Alarm, type AlarmState, type River, type WarningRecord } from "../api/schemas";
import { LaharPage, useLaharPermissions, useLT, VolcanoPicker } from "../shared/frame";
import { reasonText } from "../shared/reasons";
import { AlarmBadge, alarmLabel, alarmStyle } from "../shared/ui";
import { useLaharData, type LaharData } from "../shared/useLaharData";
import { AlarmActions } from "./AlarmActions";

const FRESH: Record<AlarmState, "ok" | "late" | "stopped"> = { normal: "ok", watch: "late", warning: "stopped", flow: "stopped" };
const LADDER: AlarmState[] = ["normal", "watch", "warning", "flow"];

export function AlarmsPage() {
  const t = useLT();
  const q = useLaharData();
  const body = q.noVolcano ? (
    <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : q.error ? (
    <ErrorState error={q.error} onRetry={q.refetch} />
  ) : q.pending || !q.data ? (
    <Loading label={t("loading")} />
  ) : q.data.rivers.length === 0 ? (
    <EmptyState title={t("noRivers")} description={t("noRiversBody")} headingLevel={2} />
  ) : (
    <AlarmsBody d={q.data} />
  );
  return (
    <LaharPage title={t("alarmsTitle")} description={t("alarmsDescription")} actions={<VolcanoPicker />}>
      {body}
    </LaharPage>
  );
}

function AlarmsBody({ d }: { d: LaharData }) {
  const t = useLT();
  const now = useNow(30_000);
  const [params] = useSearchParams();
  const focus = params.get("river");
  const from = now - 48 * 3_600_000;
  const lanes: TimelineLane[] = d.rivers.map((r) => {
    const a = d.overview.alarms.find((x) => x.river_id === r.id);
    const h = a?.history ?? [];
    return {
      key: r.id,
      label: r.display_name,
      segments: h.map((s, i) => ({ start: Date.parse(s.at), end: h[i + 1] ? Date.parse(h[i + 1]!.at) : null, status: FRESH[s.state], label: `${r.display_name}: ${alarmLabel(t, s.state)}, ${formatDateTime(s.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}` })),
    };
  });
  const sorted = [...d.rivers].sort((a, b) => SEVERITY[stateOf(d, b.id)] - SEVERITY[stateOf(d, a.id)]);
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="lh-tl" className="rounded-xl border border-line bg-surface p-4 shadow-card">
        <h2 id="lh-tl" className="type-heading mb-3 text-fg">{t("historyTitle")}</h2>
        <Timeline label={t("historyLabel")} lanes={lanes} from={from} to={now} />
        <p className="mt-2 text-xs text-fg-muted">{t("historyKey")}</p>
      </section>
      <div className="grid gap-4 xl:grid-cols-2">
        {sorted.map((r) => {
          const a = d.overview.alarms.find((x) => x.river_id === r.id);
          return a ? <AlarmCard key={r.id} d={d} river={r} alarm={a} now={now} focused={focus === r.id} /> : null;
        })}
      </div>
    </div>
  );
}

const stateOf = (d: LaharData, id: string) => d.overview.alarms.find((a) => a.river_id === id)?.state ?? "normal";

function AlarmCard({ d, river, alarm, now, focused }: { d: LaharData; river: River; alarm: Alarm; now: number; focused: boolean }) {
  const t = useLT();
  const perms = useLaharPermissions();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: "start" });
  }, [focused]);
  const th = river.thresholds;
  const event = alarm.flow_event_id ? d.events.find((e) => e.id === alarm.flow_event_id) ?? null : null;
  const row = (label: string, w: number | string, x: number | string) => (
    <tr className="border-b border-line last:border-0">
      <th scope="row" className="py-1.5 pe-3 text-left font-normal text-fg-muted">{label}</th>
      <td className="py-1.5 pe-3 text-right tabular-nums text-warn">{w}</td>
      <td className="py-1.5 text-right tabular-nums text-bad">{x}</td>
    </tr>
  );
  return (
    <article ref={ref} aria-labelledby={`lh-al-${river.id}`} className={clsx("flex min-w-0 flex-col gap-4 rounded-xl border bg-surface p-4 shadow-card", focused ? "border-accent ring-2 ring-accent" : alarm.state === "normal" ? "border-line" : alarmStyle(alarm.state).ring)}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id={`lh-al-${river.id}`} className="type-heading text-fg">{river.display_name}</h2>
          <p className="text-xs text-fg-muted">{t("since", { when: formatRelative(alarm.since, now) })}</p>
        </div>
        <ol aria-label={t("ladderLabel")} className="flex items-center gap-1">
          {LADDER.map((s) => (
            <li key={s} aria-current={s === alarm.state ? "step" : undefined} className={clsx("rounded-md", s === alarm.state ? "" : "opacity-40")}>
              {s === alarm.state ? <AlarmBadge state={s} size="lg" /> : <span className="px-1.5 text-xs text-fg-muted">{alarmLabel(t, s)}</span>}
            </li>
          ))}
        </ol>
      </header>
      {alarm.reasons.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-fg">
          {alarm.reasons.map((r) => (
            <li key={`${r.kind}-${r.detector_id}`} className="flex items-center gap-2">
              <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: alarmStyle(r.level).fill }} />
              {reasonText(t, r, d.detectors)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-muted">{t("noReasons")}</p>
      )}
      {alarm.acknowledged && (
        <p className="rounded-md bg-surface-2 px-3 py-2 text-sm text-fg">{t("ackLine", { who: alarm.acknowledged.by, when: formatRelative(alarm.acknowledged.at, now), note: alarm.acknowledged.note })}</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {event ? <Link to={`/lahar/flow/events/${event.id}`} className="text-sm text-link hover:underline">{t("openDetection")}</Link> : <span />}
        <AlarmActions river={river} alarm={alarm} points={d.points.filter((p) => p.river_id === river.id)} event={event} volcano={d.volcano.name} />
      </div>
      {alarm.warnings.length > 0 && (
        <section aria-label={t("warningsSent")}>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("warningsSent")}</h3>
          <ul className="flex flex-col gap-1">
            {alarm.warnings.map((w) => <WarningRow key={w.broadcast_id + w.at} w={w} now={now} canRead={perms.can("broadcast.messages.list")} />)}
          </ul>
        </section>
      )}
      <details className="group">
        <summary className="cursor-pointer text-sm font-medium text-fg">{t("thresholdsOf", { river: river.display_name })}</summary>
        <table className="mt-2 w-full text-sm">
          <caption className="sr-only">{t("thresholdsOf", { river: river.display_name })}</caption>
          <thead className="text-xs text-fg-muted">
            <tr className="border-b border-line">
              <th scope="col" className="py-1.5 text-left font-medium">{t("threshold")}</th>
              <th scope="col" className="py-1.5 text-right font-medium">{t("alarm_watch")}</th>
              <th scope="col" className="py-1.5 text-right font-medium">{t("alarm_warning")}</th>
            </tr>
          </thead>
          <tbody>
            {row(t("rain1h"), `${th.rain_1h_mm.watch} mm`, `${th.rain_1h_mm.warning} mm`)}
            {row(t("rain3h"), `${th.rain_3h_mm.watch} mm`, `${th.rain_3h_mm.warning} mm`)}
            {row(t("rain24h"), `${th.rain_24h_mm.watch} mm`, `${th.rain_24h_mm.warning} mm`)}
            {row(t("stormTotal"), `${th.event_total_mm.watch} mm`, `${th.event_total_mm.warning} mm`)}
            {row(t("idCurveRow"), t("idCurveValue", th.id_curve.watch), t("idCurveValue", th.id_curve.warning))}
            {row(t("flowAmplitude"), `${th.flow.watch}`, t("flowDetectionValue", { v: th.flow.detection, s: th.flow.min_duration_s }))}
          </tbody>
        </table>
        {perms.can("lahar.settings.update") && <Link to={`/lahar/settings?tab=thresholds&river=${river.id}`} className="mt-2 inline-block text-sm text-link hover:underline">{t("editThresholds")}</Link>}
      </details>
    </article>
  );
}

function WarningRow({ w, now, canRead }: { w: WarningRecord; now: number; canRead: boolean }) {
  const t = useLT();
  const b = useBroadcastRef(w.broadcast_id, canRead);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="min-w-0">
        {canRead ? <Link to={`/broadcast/broadcasts/${encodeURIComponent(w.broadcast_id)}`} className="text-link hover:underline">{b.data?.title ?? w.title}</Link> : w.title}
        <span className="text-xs text-fg-muted"> · {t("warningBy", { who: w.by, when: formatRelative(w.at, now) })}</span>
      </span>
      {b.data && <span className="text-xs text-fg-muted">{t("broadcastStatus", { status: b.data.status })}</span>}
    </li>
  );
}
