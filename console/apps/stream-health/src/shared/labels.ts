/** Message keys for kinds, hops, states and severities, and words for layers and flag kinds. */
import { categoryLabel, type AppCategory } from "@openkaldera/app-sdk";
import type { Hop } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";

export type Key = keyof (typeof streamHealthMessages)["en"];
export type Translate = (k: Key, v?: Record<string, string | number>) => string;

export const KIND_KEY: Record<string, Key | undefined> = {
  service: "kindService",
  gateway: "kindGateway",
  "gateway-uplink": "kindGatewayUplink",
  "acquisition-server": "kindAcquisitionServer",
  station: "kindStation",
  post: "kindPost",
  stream: "kindStream",
  channel: "kindChannel",
  application: "kindApplication",
  "consumer-group": "kindConsumerGroup",
  release: "kindRelease",
  backup: "kindBackup",
};
export const HOP_KEY: Record<Hop, Key> = { gateway: "hopGateway", ingest: "hopIngest", archive: "hopArchive" };
export const LEGEND: Record<Freshness, Key> = { ok: "legendOk", late: "legendLate", stopped: "legendStopped", unknown: "legendUnknown" };
export const SEV_KEY = { fault: "sevFault", warning: "sevWarning", info: "sevInfo" } as const;

/** A flag kind in words ("Flatline"), or the kind itself for one this console does not know yet. */
export function kindName(t: (k: Key) => string, kind: string): string {
  const k = `qc_${kind.replace(/-/g, "_")}` as Key;
  const text = t(k);
  return text.endsWith(k) ? kind : text;
}

export function layerName(layer: string): string {
  try {
    return categoryLabel(layer as AppCategory);
  } catch {
    return layer;
  }
}
