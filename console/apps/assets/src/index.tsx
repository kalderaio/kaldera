import { lazy } from "react";
import { Package } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { assetsMessages } from "./messages";

const AssetPage = lazy(() => import("./AssetPage").then((m) => ({ default: m.AssetPage })));
const AssetsPage = lazy(() => import("./AssetsPage").then((m) => ({ default: m.AssetsPage })));

export const app = defineApp({
  id: "assets",
  messages: assetsMessages,
  category: "field-infrastructure",
  layer: "field-infrastructure",
  version: "1.0.0",
  permissions: [
    "planner.maintenance.list", "planner.tasks.list", "registry.acquisitions.get", "registry.assets.create", "registry.assets.delete", "registry.assets.get",
    "registry.assets.update", "registry.datasets.get", "registry.instruments.get", "registry.links.get",
    "registry.network.read", "registry.network.readPreciseLocation", "registry.records.write", "registry.sites.get",
    "registry.sites.readPreciseLocation", "registry.stations.get", "registry.stations.readPreciseLocation",
    "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: Package,
  keywords: ["inventory", "equipment", "lifecycle", "spares"],
  routes: [
    { path: "", element: <AssetsPage /> },
    { path: ":id", element: <AssetPage /> },
  ],
});
