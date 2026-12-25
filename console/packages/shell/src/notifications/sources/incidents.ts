import type { TrackedIncident } from "@openkaldera/sdk";
import type { FeedItem, Texts } from "../types";

/** Low layers are diagnosed on the stream health page; services and applications on the services page. */
function incidentHref(layer: string): string {
  return layer === "data-services" || layer === "applications" ? "/services" : "/stream-health";
}

export function fromIncidents(open: TrackedIncident[], tx: Texts): FeedItem[] {
  return open
    .filter((i) => !i.resolved_at)
    .map((i) => ({
      id: `incident:${i.key}`,
      source: "incident",
      severity: "error",
      title: tx.incidentTitle({ kind: i.root.kind, id: i.root.id }),
      detail: tx.incidentDetail({ reason: i.reason, impacted: i.impacted.length }),
      at: Date.parse(i.opened_at),
      href: incidentHref(i.root.layer),
    }));
}
