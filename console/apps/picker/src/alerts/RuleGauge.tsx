/** A rule as a gauge of its value against its threshold. */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { type RuleStatus } from "../api";
import { pickerMessages } from "../messages";
import { SEVERITY_STYLE, formatMeasure, formatWindow, severityOf } from "./format";

export function RuleGauge({ rule: r }: { rule: RuleStatus }) {
  const t = useT(pickerMessages);
  const sev = SEVERITY_STYLE[severityOf(r.severity)];
  const firing = r.state === "firing";
  // The bar spans 0 to 1.5 × threshold, with the threshold marked, so "how far past it" is visible too.
  const frac = Math.max(0, Math.min(1, (Number.isFinite(r.ratio) ? r.ratio : 0) / 1.5));
  const percent = Math.round((Number.isFinite(r.ratio) ? r.ratio : 0) * 100);
  return (
    <div className={clsx("rounded-lg border p-3", firing ? sev.box : "border-line bg-surface")}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-semibold">{r.display_name}</p>
        <span className={clsx("text-xs font-semibold", firing ? sev.text : "text-fg-muted")}>{firing ? t("ruleFiring") : t("ruleOk")}</span>
      </div>
      <p className="mt-1 text-xl font-bold tabular-nums">
        {formatMeasure(r.measure, r.value)}
        <span className="ms-1.5 text-xs font-medium text-fg-muted">{t("perWindow", { window: formatWindow(r.window_s) })}</span>
      </p>
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={r.threshold * 1.5}
        aria-valuenow={Math.min(r.value, r.threshold * 1.5)}
        aria-label={t("ruleGauge", { name: r.display_name, value: formatMeasure(r.measure, r.value), threshold: formatMeasure(r.measure, r.threshold), percent })}
        className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={clsx("h-full rounded-full", firing ? sev.bar : r.ratio >= 0.7 ? "bg-warn" : "bg-accent")} style={{ width: `${frac * 100}%` }} />
        <div aria-hidden className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: `${(1 / 1.5) * 100}%` }} />
      </div>
      <p className="mt-1.5 flex justify-between text-xs text-fg-muted">
        <span>{r.types.join(" · ")}</span>
        <span>{t("ruleThreshold", { value: formatMeasure(r.measure, r.threshold) })}</span>
      </p>
    </div>
  );
}
