import type { EventKind } from "../api/schemas";

export const KIND_KEY: Record<EventKind, "kindAntenna" | "kindReceiver" | "kindMaintenance" | "kindEarthquake" | "kindEruption" | "kindGap" | "kindOther"> = {
  antenna_change: "kindAntenna",
  receiver_change: "kindReceiver",
  maintenance: "kindMaintenance",
  earthquake: "kindEarthquake",
  eruption: "kindEruption",
  data_gap: "kindGap",
  other: "kindOther",
};
