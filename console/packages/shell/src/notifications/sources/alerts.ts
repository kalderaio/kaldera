import { formatNumber, formatSeconds } from "@openkaldera/i18n";
import type { ActivityAlert } from "@openkaldera/sdk";
import type { FeedItem, Severity, Texts } from "../types";

/** A measure's value as people read it: counts whole, energy in J/kJ/MJ/GJ, magnitudes with one decimal. */
export function formatMeasure(measure: string, v: number): string {
  if (measure === "energy_j") {
    const units: [number, string][] = [
      [1e12, "TJ"],
      [1e9, "GJ"],
      [1e6, "MJ"],
      [1e3, "kJ"],
    ];
    for (const [f, u] of units) if (Math.abs(v) >= f) return `${formatNumber(v / f, { maximumFractionDigits: 1 })} ${u}`;
    return `${formatNumber(v, { maximumFractionDigits: 0 })} J`;
  }
  if (measure === "magnitude_max") return `M ${formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  return formatNumber(v, { maximumFractionDigits: 0 });
}

const alertSeverity = (s: string): Severity => (s === "critical" ? "critical" : s === "info" ? "info" : "warning");

export function fromAlerts(alerts: ActivityAlert[], tx: Texts): FeedItem[] {
  return alerts
    .filter((a) => a.state === "firing")
    .map((a) => ({
      id: `alert:${a.id}`,
      source: "alert",
      severity: alertSeverity(a.severity),
      title: a.display_name,
      detail: tx.alertDetail({
        value: formatMeasure(a.measure, a.value),
        threshold: formatMeasure(a.measure, a.threshold),
        window: formatSeconds(a.window_s),
        volcano: a.volcano,
      }),
      at: Date.parse(a.started_at),
      href: "/picker/alerts",
    }));
}
