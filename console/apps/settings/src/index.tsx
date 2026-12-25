import { lazy } from "react";
import { Settings2 } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { settingsMessages } from "./messages";

const OverviewPage = lazy(() => import("./overview/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const GeneralPage = lazy(() => import("./general/GeneralPage").then((m) => ({ default: m.GeneralPage })));
const EventTypesPage = lazy(() => import("./types/EventTypesPage").then((m) => ({ default: m.EventTypesPage })));
const VolcanoesPage = lazy(() => import("./volcanoes/VolcanoesPage").then((m) => ({ default: m.VolcanoesPage })));
const RoutingPage = lazy(() => import("./routing/RoutingPage").then((m) => ({ default: m.RoutingPage })));

/** Platform settings: what applies to the whole installation, one sidebar page per area. */
export const app = defineApp({
  id: "settings",
  contentWidth: "full",
  messages: settingsMessages,
  category: "platform",
  layer: "platform",
  version: "1.0.0",
  permissions: ["events.eventTypes.list", "events.eventTypes.manage", "events.settings.read", "events.settings.update", "events.routing.read", "events.routing.update", "events.alertRouting.test", "fdsnws.stations.read", "iam.settings.read", "iam.settings.update"],
  icon: Settings2,
  keywords: ["settings", "configuration", "customization", "customisation", "branding", "observatory", "event types", "vocabulary", "volcanoes", "alert routing", "channels", "telegram", "pengaturan", "rute peringatan", "kanal", "konfigurasi", "jenis peristiwa", "gunung api"],
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "general", element: <GeneralPage />, contentWidth: "form" },
    { path: "event-types", element: <EventTypesPage />, contentWidth: "default" },
    { path: "volcanoes", element: <VolcanoesPage /> },
    { path: "alert-routing", element: <RoutingPage /> },
  ],
  navigation: [
    { text: "navOverview", path: "" },
    { text: "navGeneral", path: "general" },
    { text: "navTypes", path: "event-types" },
    { text: "navVolcanoes", path: "volcanoes" },
    { text: "navRouting", path: "alert-routing" },
  ],
});
