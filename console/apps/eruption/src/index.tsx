import { lazy } from "react";
import { Flame } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { eruptionMessages } from "./messages";

const EruptionPage = lazy(() => import("./EruptionPage").then((m) => ({ default: m.EruptionPage })));

export const app = defineApp({
  id: "eruption",
  messages: eruptionMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "alarms.alarms.read", "alarms.alarms.respond", "alarms.rota.read", "aviation.notices.create", "aviation.notices.list", "aviation.observations.list",
    "broadcast.messages.create", "broadcast.messages.list", "dataapi.segments.read", "events.assessments.read", "events.assessments.write", "events.catalogues.get",
    "events.eruptions.declare", "events.eruptions.note", "events.eruptions.read", "events.settings.read", "fdsnws.streams.read", "health.platform.read", "live.feeds.watch",
    "obslog.log.read", "registry.network.read", "registry.network.readPreciseLocation", "seedlink.streams.read",
  ],
  icon: Flame,
  keywords: ["eruption", "crisis", "situation", "duty", "timeline", "ash", "erupsi", "letusan", "krisis", "jaga"],
  contentWidth: "full",
  volcano: true,
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpDeclareTitle", body: "helpDeclareBody" },
      { title: "helpNowTitle", body: "helpNowBody" },
      { title: "helpHappenedTitle", body: "helpHappenedBody" },
      { title: "helpTrustTitle", body: "helpTrustBody" },
    ],
  },
  routes: [{ path: "", element: <EruptionPage />, layout: "workspace", density: "compact" }],
});
