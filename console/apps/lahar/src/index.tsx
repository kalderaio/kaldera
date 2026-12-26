import { lazy } from "react";
import { Waves } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { laharMessages } from "./messages";
import "./lahar.css";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./overview/OverviewPage"), "OverviewPage");
const RainPage = named(() => import("./rain/RainPage"), "RainPage");
const FlowPage = named(() => import("./flow/FlowPage"), "FlowPage");
const FlowEventPage = named(() => import("./flow/FlowEventPage"), "FlowEventPage");
const AlarmsPage = named(() => import("./alarms/AlarmsPage"), "AlarmsPage");
const EventsPage = named(() => import("./events/EventsPage"), "EventsPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

/** Rain over a volcano's river catchments, lahar flow detection in the rivers, alarms and warnings downstream. */
export const app = defineApp({
  id: "lahar",
  messages: laharMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "lahar.status.read", "lahar.alarms.acknowledge", "lahar.warnings.record", "lahar.detections.review", "lahar.lahars.update", "lahar.settings.update",
    "registry.network.read", "dataapi.observations.read", "live.feeds.watch", "live.feeds.watchRestricted", "broadcast.templates.list", "broadcast.contacts.list",
    "broadcast.messages.create", "broadcast.messages.list", "events.settings.read",
  ],
  icon: Waves,
  keywords: ["lahar", "rain", "rain gauge", "flow", "afm", "acoustic flow monitor", "debris flow", "mudflow", "river", "catchment", "banjir lahar", "hujan", "curah hujan", "sungai", "aliran"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpStatesTitle", body: "helpStatesBody", pages: ["", "rain"] },
      { title: "helpRainTitle", body: "helpRainBody", pages: ["rain"] },
      { title: "helpFlowTitle", body: "helpFlowBody", pages: ["flow", "flow/events/:id"] },
      { title: "helpWarnTitle", body: "helpWarnBody" },
    ],
  },
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "rain", element: <RainPage />, layout: "workspace", density: "compact" },
    { path: "flow", element: <FlowPage /> },
    { path: "flow/events/:id", element: <FlowEventPage /> },
    { path: "alarms", element: <AlarmsPage /> },
    { path: "events", element: <EventsPage /> },
    { path: "settings", element: <SettingsPage /> },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navRain", path: "rain" },
    { text: "navFlow", path: "flow" },
    { text: "navAlarms", path: "alarms" },
    { text: "navEvents", path: "events" },
    { text: "navSettings", path: "settings" },
  ],
});
