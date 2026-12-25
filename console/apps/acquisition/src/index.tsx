import { lazy } from "react";
import { Cable } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { acquisitionMessages } from "./messages";

const OverviewPage = lazy(() => import("./overview/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const ListPage = lazy(() => import("./list/ListPage").then((m) => ({ default: m.ListPage })));
const AcquisitionPage = lazy(() => import("./detail/AcquisitionPage").then((m) => ({ default: m.AcquisitionPage })));

export const app = defineApp({
  id: "acquisition",
  messages: acquisitionMessages,
  category: "acquisition",
  layer: "acquisition",
  version: "1.0.0",
  permissions: [
    "device.stations.getStatus", "device.status.read", "registry.acquisitions.create", "registry.acquisitions.delete",
    "registry.acquisitions.get", "registry.acquisitions.update", "registry.assets.get", "registry.datasets.get",
    "registry.instruments.get", "registry.links.get", "registry.network.read", "registry.network.readPreciseLocation",
    "registry.sites.get", "registry.sites.readPreciseLocation", "registry.stations.get",
    "registry.stations.readPreciseLocation", "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: Cable,
  keywords: ["acquisition", "modbus", "script", "legacy", "migration", "driver", "edge", "computer", "windows", "database", "akuisisi", "skrip", "migrasi", "komputer"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLegacyTitle", body: "helpLegacyBody" },
      { title: "helpStatesTitle", body: "helpStatesBody" },
      { title: "helpWindowsTitle", body: "helpWindowsBody" },
    ],
  },
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "all", element: <ListPage /> },
    { path: ":id", element: <AcquisitionPage /> },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navAll", path: "all" },
  ],
});
