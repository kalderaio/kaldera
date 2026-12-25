/** The page's wording for rates, delays, topics and problems, in the current locale. */
import { formatDateTime, formatNumber, formatSeconds } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import { PLATFORM_SERVICES } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";
import { eventStreamsMessages } from "./messages";
import { KNOWN_TOPICS, retentionParts, type Problem } from "./model";

type Key = keyof (typeof eventStreamsMessages)["en"];

const CARRIES: Record<string, Key> = {
  "waveform.mseed.v1": "carries_waveform",
  "telemetry.v1": "carries_telemetry",
  "segment.meta.v1": "carries_segment",
  "ingest.dlq.v1": "carries_ingestDlq",
  "waveform.deadletter.v1": "carries_waveformDlq",
  "event.catalog.v1": "carries_catalog",
  "alert.activity.v1": "carries_alert",
  "assessment.v1": "carries_assessment",
  "resource.events.registry": "carries_registry",
};

const STATE: Record<Freshness, Key> = { ok: "stateOk", late: "stateLate", stopped: "stateStopped", unknown: "stateUnknown" };

export function useStreamText() {
  const t = useT(eventStreamsMessages);
  const rate = (r: number | null) => (r === null ? "—" : t("perSecond", { rate: formatNumber(r, { maximumFractionDigits: r < 10 ? 1 : 0 }) }));
  const behind = (s: number | null) => (s === null ? "—" : formatSeconds(Math.round(s)));
  const service = (id: string) => (id === "events" ? t("eventsService") : (PLATFORM_SERVICES.find((s) => s.id === id)?.name() ?? id));
  const carries = (topic: string) => (CARRIES[topic] ? t(CARRIES[topic]) : t("roleUnknown"));
  const role = (topic: string) => {
    const r = KNOWN_TOPICS[topic]?.role;
    return r === "data" ? t("roleData") : r === "events" ? t("roleEvents") : r === "deadLetter" ? t("roleDeadLetter") : t("roleUnknown");
  };
  const retention = (ms: number) => {
    const p = retentionParts(ms);
    switch (p.unit) {
      case "forever":
        return t("retentionForever");
      case "unknown":
        return t("retentionUnknown");
      case "day":
        return t("retentionDay", { value: p.value });
      case "hour":
        return t("retentionHour", { value: p.value });
      default:
        return t("retentionMinute", { value: p.value });
    }
  };
  const state = (s: Freshness) => t(STATE[s]);
  const time = (iso: string) => formatDateTime(iso, { timeStyle: "medium" });

  const problem = (p: Problem): string => {
    if (p.kind === "topic") {
      const topic = p.topic.name;
      switch (p.issue) {
        case "offline":
          return t("problemOffline", { topic, count: p.topic.offline });
        case "underReplicated":
          return t("problemUnderReplicated", { topic, count: p.topic.under_replicated });
        case "silent":
          return t("problemSilent", { topic });
        default:
          return t("problemRejecting", { topic });
      }
    }
    const group = p.group.id;
    const topic = p.consumer.topic;
    switch (p.issue) {
      case "noMembers":
        return t("problemNoMembers", { group });
      case "stalled":
        return t("problemStalled", { group, topic });
      case "behind":
        return t("problemBehind", { group, topic, behind: behind(p.consumer.lag_seconds) });
      default:
        return t("problemCatchingUp", { group, topic });
    }
  };

  return { t, rate, behind, service, carries, role, retention, state, time, problem };
}
