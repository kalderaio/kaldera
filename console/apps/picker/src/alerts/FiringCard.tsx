/** A firing alert, large: severity, value against threshold, timing, acknowledgement and who was notified. */
import clsx from "clsx";
import { useState } from "react";
import { Link } from "react-router";
import { BellRing, Check } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import { formatInstant } from "@openkaldera/wavecharts";
import { useQueryClient } from "@tanstack/react-query";
import { acknowledgeAlert, applyAlert, typeInfo, useEventTypes, type Alert } from "../api";
import { pickerMessages } from "../messages";
import { Deliveries } from "./Deliveries";
import { formatDuration } from "../shared/util";
import { SEVERITY_STYLE, formatMeasure, formatWindow, severityOf } from "./format";

export function FiringCard({ alert: a, tz, canAck }: { alert: Alert; tz: string; canAck: boolean }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const qc = useQueryClient();
  const types = useEventTypes();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sev = SEVERITY_STYLE[severityOf(a.severity)];
  const started = Date.parse(a.started_at);
  const sevLabel = severityOf(a.severity) === "critical" ? t("severityCritical") : severityOf(a.severity) === "warning" ? t("severityWarning") : t("severityInfo");
  const eventsHref = `../events?${new URLSearchParams({ type: a.types.join(","), range: a.window_s > 86_400 ? "30d" : "7d" })}`;
  const ack = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await acknowledgeAlert(a.id);
      if (res) applyAlert(qc, res);
    } catch (e) {
      setError(t("acknowledgeFailed", { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className={clsx("rounded-xl border p-4 shadow-card", sev.box)} aria-label={`${sevLabel}: ${a.display_name}`}>
      <div className="flex items-start gap-3">
        <sev.Icon aria-hidden className={clsx("mt-0.5 size-6 shrink-0", sev.text)} />
        <div className="min-w-0 flex-1">
          <p className={clsx("type-eyebrow", sev.text)}>{sevLabel}</p>
          <h3 className="text-lg font-semibold text-fg">{a.display_name}</h3>
          <p className="mt-1 text-2xl font-bold tabular-nums text-fg">
            {formatMeasure(a.measure, a.value)}
            <span className="ms-2 text-sm font-medium text-fg-muted">{t("perWindow", { window: formatWindow(a.window_s) })} · {t("ruleThreshold", { value: formatMeasure(a.measure, a.threshold) })}</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {a.types.map((code) => {
              const info = typeInfo(types.data, code, locale);
              return (
                <span key={code} className="inline-flex items-center gap-1 rounded-md bg-surface px-1.5 py-0.5 text-xs font-semibold">
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: info.color }} />
                  {code}
                </span>
              );
            })}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <div><dt className="sr-only">{t("alertStarted", { time: "" })}</dt><dd>{t("alertStarted", { time: formatInstant(started, tz, false) })}</dd></div>
            <div><dt className="sr-only">{t("alertPeak", { value: "" })}</dt><dd>{t("alertPeak", { value: formatMeasure(a.measure, a.peak) })}</dd></div>
            <div><dt className="sr-only">{t("alertLasted", { duration: "" })}</dt><dd>{t("alertLasted", { duration: formatDuration((Date.now() - started) / 1000) })}</dd></div>
            <div>
              <dt className="sr-only">{t("alertEvents", { count: a.event_ids.length })}</dt>
              <dd>
                <Link to={eventsHref} className="font-medium text-link underline-offset-2 hover:underline">
                  {t("alertEvents", { count: a.event_ids.length })} · {t("alertEventsLink")}
                </Link>
              </dd>
            </div>
          </dl>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {a.acknowledged_by ? (
              <p className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
                <Check aria-hidden className="size-4" />
                {t("acknowledgedBy", { who: a.acknowledged_by, time: a.acknowledged_at ? formatInstant(Date.parse(a.acknowledged_at), tz, false) : "" })}
              </p>
            ) : canAck ? (
              <Button size="sm" onClick={ack} loading={busy}>
                {!busy && <BellRing aria-hidden className="size-4" />}
                {t("acknowledge")}
              </Button>
            ) : null}
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          </div>
          <div className="mt-3 border-t border-current/10 pt-2">
            <Deliveries alertId={a.id} tz={tz} />
          </div>
        </div>
      </div>
    </article>
  );
}
