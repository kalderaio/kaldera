import { lazy } from "react";
import { AudioWaveform } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { liveMessages } from "./messages";

const LivePage = lazy(() => import("./LivePage").then((m) => ({ default: m.LivePage })));

export const app = defineApp({
  id: "live",
  messages: liveMessages,
  category: "streams",
  layer: "streams",
  version: "1.0.0",
  permissions: [
    "fdsnws.stations.read", "fdsnws.stations.readPreciseLocation", "fdsnws.streams.read", "health.platform.read",
    "seedlink.streams.read",
  ],
  icon: AudioWaveform,
  keywords: ["live", "realtime", "waveform", "seismogram", "seedlink", "helicorder", "langsung", "gelombang"],
  help: {
    summary: "helpSummary",
    topics: [{ title: "helpChannelsTitle", body: "helpChannelsBody" }, { title: "helpLatencyTitle", body: "helpLatencyBody", pages: [""] }, { title: "helpGapsTitle", body: "helpGapsBody", pages: [""] }],
    shortcuts: [{ keys: ["Delete"], action: "helpRemoveChip" }],
  },
  density: "compact",
  routes: [{ path: "", element: <LivePage /> }],
  navigation: [{ text: "navLive", path: "" }],
});
