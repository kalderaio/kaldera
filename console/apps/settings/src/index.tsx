import { lazy } from "react";
import { Settings2 } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { settingsMessages } from "./messages";

const OverviewPage = lazy(() => import("./overview/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const SetupPage = lazy(() => import("./setup/SetupPage").then((m) => ({ default: m.SetupPage })));
const SetupInvite = lazy(() => import("./setup/SetupInvite").then((m) => ({ default: m.SetupInvite })));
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
  permissions: [
    "device.status.read", "events.eventTypes.list", "events.eventTypes.manage", "events.settings.read", "events.settings.update",
    "events.routing.read", "events.routing.update", "events.alertRouting.test", "fdsnws.stations.read", "fdsnws.streams.read",
    "iam.bindings.set", "iam.serviceTokens.create", "iam.settings.read", "iam.settings.update", "ingest.watermarks.read",
    "registry.gateways.create", "registry.gateways.update", "registry.inventory.read", "registry.inventory.update",
    "registry.network.read", "registry.network.readPreciseLocation", "registry.networks.create", "registry.networks.update",
    "registry.sites.create", "registry.volcanoes.create",
  ],
  icon: Settings2,
  keywords: ["settings", "configuration", "customization", "customisation", "branding", "observatory", "event types", "vocabulary", "volcanoes", "alert routing", "channels", "telegram", "pengaturan", "rute peringatan", "kanal", "konfigurasi", "setup", "first installation", "penyiapan", "jenis peristiwa", "gunung api"],
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "setup", element: <SetupPage />, contentWidth: "default" },
    { path: "general", element: <GeneralPage />, contentWidth: "form" },
    { path: "event-types", element: <EventTypesPage />, contentWidth: "default" },
    { path: "volcanoes", element: <VolcanoesPage /> },
    { path: "alert-routing", element: <RoutingPage /> },
  ],
  navigation: [
    { text: "navOverview", path: "" },
    { text: "navSetup", path: "setup" },
    { text: "navGeneral", path: "general" },
    { text: "navTypes", path: "event-types" },
    { text: "navVolcanoes", path: "volcanoes" },
    { text: "navRouting", path: "alert-routing" },
  ],
  homeWidget: () => <SetupInvite />,
});
