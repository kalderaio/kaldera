import { CircleCheck, CircleX, Info, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Severity, Source } from "./types";

type SeverityKey = "sevCritical" | "sevError" | "sevWarning" | "sevInfo" | "sevSuccess";

/** Each severity's icon, colours and text label (never colour alone). */
export const severityStyle: Record<Severity, { icon: LucideIcon; text: string; soft: string; label: SeverityKey }> = {
  critical: { icon: OctagonAlert, text: "text-bad", soft: "bg-bad-soft", label: "sevCritical" },
  error: { icon: CircleX, text: "text-bad", soft: "bg-bad-soft", label: "sevError" },
  warning: { icon: TriangleAlert, text: "text-warn", soft: "bg-warn-soft", label: "sevWarning" },
  info: { icon: Info, text: "text-info", soft: "bg-info-soft", label: "sevInfo" },
  success: { icon: CircleCheck, text: "text-ok", soft: "bg-ok-soft", label: "sevSuccess" },
};

/** A source's name as a filter (plural) and on an item (singular). */
export const sourceLabel = { alarm: "sourceAlarm", alert: "sourceAlert", incident: "sourceIncident", station: "sourceStation", app: "sourceApp" } as const satisfies Record<Source, string>;
export const sourceItemLabel = {
  alarm: "sourceAlarmOne",
  alert: "sourceAlertOne",
  incident: "sourceIncidentOne",
  station: "sourceStationOne",
  app: "sourceAppOne",
} as const satisfies Record<Source, string>;
