import { lazy } from "react";
import { Radio } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { stationsMessages } from "./messages";

const StationDetail = lazy(() => import("./StationDetail").then((m) => ({ default: m.StationDetail })));
const AgentsPage = lazy(() => import("./AgentsPage").then((m) => ({ default: m.AgentsPage })));
const InventoryPage = lazy(() => import("./inventory/InventoryPage").then((m) => ({ default: m.InventoryPage })));
const NoiseOverview = lazy(() => import("./noise/NoiseOverview").then((m) => ({ default: m.NoiseOverview })));
const Stations = lazy(() => import("./StationsBoard").then((m) => ({ default: m.Stations })));

export const app = defineApp({
  id: "stations",
  contentWidth: "full",
  messages: stationsMessages,
  category: "acquisition",
  layer: "acquisition",
  version: "2.0.0",
  permissions: [
    "access.stationSessions.create", "access.stationSessions.list", "access.targets.list", "dataapi.observations.read",
    "dataapi.segments.read", "device.desiredState.get", "device.desiredState.update", "device.stations.getStatus",
    "device.status.read", "fdsnws.streams.read", "health.platform.read", "iam.serviceTokens.create",
    "iam.serviceTokens.list", "logs.stations.request", "planner.maintenance.list", "planner.tasks.list", "qc.stations.read", "qc.streams.read",
    "registry.acquisitions.get", "registry.assets.get", "registry.datasets.get", "registry.instruments.get", "registry.inventory.read", "registry.inventory.update",
    "registry.links.get", "registry.network.read", "registry.network.readPreciseLocation", "registry.sites.create",
    "registry.sites.get", "registry.sites.readPreciseLocation", "registry.stations.get",
    "registry.stations.readPreciseLocation", "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: Radio,
  keywords: ["agents", "fleet", "devices", "heartbeat", "desired state", "map", "quality", "gps", "stasiun", "noise", "ppsd", "derau"],
  help: {
    summary: "appDescription",
    topics: [
      { title: "helpNoiseTitle", body: "helpNoiseBody", pages: ["noise"] },
      { title: "helpNoiseBadTitle", body: "helpNoiseBadBody", pages: ["noise"] },
    ],
  },
  routes: [
    { path: "", element: <Stations />, density: "compact" },
    { path: "agents", element: <AgentsPage /> },
    { path: "inventory", element: <InventoryPage /> },
    { path: "noise", element: <NoiseOverview />, density: "compact" },
    { path: ":id", element: <StationDetail /> },
  ],
  navigation: [
    { text: "navAll", path: "" },
    { text: "navAgents", path: "agents" },
    { text: "navInventory", path: "inventory" },
    { text: "navNoise", path: "noise" },
  ],
});
