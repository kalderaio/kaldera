/** How alerts read: severity styles, a rule's value in its unit, and its window. */
import { AlertTriangle, Info, OctagonAlert } from "lucide-react";
import { formatNumber } from "@openkaldera/app-sdk";
import { formatEnergy, formatMagnitude } from "../shared/util";

export type Severity = "critical" | "warning" | "info";

export const SEVERITY_STYLE: Record<Severity, { box: string; text: string; bar: string; Icon: typeof Info }> = {
  critical: { box: "border-bad/40 bg-bad-soft", text: "text-bad", bar: "bg-bad", Icon: OctagonAlert },
  warning: { box: "border-warn/40 bg-warn-soft", text: "text-warn", bar: "bg-warn", Icon: AlertTriangle },
  info: { box: "border-info/40 bg-info-soft", text: "text-info", bar: "bg-info", Icon: Info },
};

export function severityOf(s: string): Severity {
  return s === "critical" || s === "warning" ? s : "info";
}

export function formatMeasure(measure: string, v: number): string {
  if (measure === "energy_j") return formatEnergy(v);
  if (measure === "magnitude_max") return formatMagnitude(v);
  return formatNumber(v, { maximumFractionDigits: 0 });
}

export function formatWindow(s: number): string {
  if (s % 86_400 === 0) return `${s / 86_400} d`;
  if (s % 3600 === 0) return `${s / 3600} h`;
  if (s % 60 === 0) return `${s / 60} min`;
  return `${s} s`;
}
