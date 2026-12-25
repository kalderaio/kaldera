import { lazy } from "react";
import { Gauge } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { overviewMessages } from "./messages";

const Overview = lazy(() => import("./Overview").then((m) => ({ default: m.Overview })));
const SituationStrip = lazy(() => import("./Overview").then((m) => ({ default: m.SituationStrip })));

export const app = defineApp({
  id: "overview",
  messages: overviewMessages,
  category: "platform",
  layer: "platform",
  version: "2.0.0",
  permissions: [
    "fdsnws.streams.read", "health.platform.read", "registry.acquisitions.get", "registry.assets.get",
    "registry.datasets.get", "registry.instruments.get", "registry.links.get", "registry.network.read",
    "registry.network.readPreciseLocation", "registry.sites.get", "registry.sites.readPreciseLocation",
    "registry.stations.get", "registry.stations.readPreciseLocation", "registry.volcanoes.get",
    "registry.volcanoes.readPreciseLocation", "wavearchive.archive.read",
  ],
  icon: Gauge,
  keywords: ["dashboard", "situation", "health", "summary", "wall", "map", "situasi", "papan"],
  help: {
    summary: "helpSummary",
    topics: [{ title: "helpVerdictTitle", body: "helpVerdictBody" }, { title: "helpWallTitle", body: "helpWallBody" }, { title: "helpLayersTitle", body: "helpLayersBody" }],
  },
  routes: [{ path: "", element: <Overview /> }],
  navigation: [{ text: "navBoard", path: "" }],
  // The situation strip leads console home: verdict and layers above the launcher.
  homeWidget: () => <SituationStrip />,
});
