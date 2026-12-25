import type { Freshness } from "@kalderaio/ui";
import { stationsMessages } from "./messages";

export type Key = keyof (typeof stationsMessages)["en"];
export const LEGEND: Record<Freshness, Key> = { ok: "legendOk", late: "legendLate", stopped: "legendStopped", unknown: "legendUnknown" };
