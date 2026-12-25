import { z } from "zod";
import type { FeedItem, Severity, Texts } from "../types";

export const myAlarmSchema = z.object({
  id: z.string(),
  title: z.string(),
  severity: z.enum(["critical", "high", "medium", "low"]),
  state: z.enum(["raised", "acknowledged", "resolved", "cleared"]),
  shelved: z.boolean(),
  raised_at: z.string(),
  team_name: z.string().default(""),
});
export type MyAlarm = z.infer<typeof myAlarmSchema>;
export const myAlarmsResponse = z.object({ alarms: z.array(myAlarmSchema) });

const SEVERITY: Record<MyAlarm["severity"], Severity> = { critical: "critical", high: "error", medium: "warning", low: "info" };

/** Alarms assigned to or paged to the signed-in person that are still open and not shelved. */
export function fromAlarms(list: MyAlarm[], tx: Texts): FeedItem[] {
  return list
    .filter((a) => (a.state === "raised" || a.state === "acknowledged") && !a.shelved)
    .map((a) => ({
      id: `alarm:${a.id}`,
      source: "alarm",
      severity: SEVERITY[a.severity],
      title: a.title,
      detail: a.state === "raised" ? tx.alarmRaised(a.team_name) : tx.alarmAcknowledged(a.team_name),
      at: Date.parse(a.raised_at),
      href: `/alarms/a/${encodeURIComponent(a.id)}`,
    }));
}
