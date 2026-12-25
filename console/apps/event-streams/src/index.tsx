import { lazy } from "react";
import { Waypoints } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { eventStreamsMessages } from "./messages";

const EventStreams = lazy(() => import("./EventStreams").then((m) => ({ default: m.EventStreams })));

/** Kafka across the platform: topics, write rates, consumer lag. Read from the health service. */
export const app = defineApp({
  id: "event-streams",
  messages: eventStreamsMessages,
  category: "data-services",
  layer: "data-services",
  version: "1.0.0",
  permissions: ["health.platform.read"],
  icon: Waypoints,
  keywords: ["kafka", "topic", "consumer", "lag", "partition", "broker", "throughput", "streaming"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLagTitle", body: "helpLagBody" },
      { title: "helpStalledTitle", body: "helpStalledBody" },
      { title: "helpSeedlinkTitle", body: "helpSeedlinkBody" },
      { title: "helpSizeTitle", body: "helpSizeBody" },
    ],
  },
  density: "compact",
  routes: [{ path: "", element: <EventStreams /> }],
});
