/**
 * The notification centre's feed: one list built from activity alerts, health incidents (layers and
 * fault isolation), stations that need attention, alarms paged to the signed-in person, and messages apps sent
 * through the shell.
 */
import type { NotificationType } from "@openkaldera/app-sdk";

/** Severity, worst first. Every severity is shown with a text label as well as a colour and an icon. */
export type Severity = "critical" | "error" | "warning" | "info" | "success";
export const SEVERITIES: Severity[] = ["critical", "error", "warning", "info", "success"];

export type Source = "alarm" | "alert" | "incident" | "station" | "app";
export const SOURCES: Source[] = ["alarm", "alert", "incident", "station", "app"];

export type FeedItem = {
  /** Stable across refreshes: the same alert, incident or station state keeps its id. */
  id: string;
  source: Source;
  severity: Severity;
  title: string;
  detail: string;
  /** When it began, in milliseconds. */
  at: number;
  href?: string;
};

/** A message an app sent through shell.notify, kept for the session. */
export type AppMessage = { id: string; type: NotificationType; header: string; content?: string; at: number };

/** Translations the builders need; the component passes its catalog. */
export type Texts = {
  alertDetail: (v: { value: string; threshold: string; window: string; volcano: string }) => string;
  incidentTitle: (v: { kind: string; id: string }) => string;
  incidentDetail: (v: { reason: string; impacted: number }) => string;
  stationOffline: string;
  stationBacklog: (size: string) => string;
  alarmRaised: (team: string) => string;
  alarmAcknowledged: (team: string) => string;
};
