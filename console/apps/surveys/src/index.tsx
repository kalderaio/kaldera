import { lazy } from "react";
import { ClipboardList } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { surveysMessages } from "./messages";

const SurveysPage = lazy(() => import("./SurveysPage").then((m) => ({ default: m.SurveysPage })));

export const app = defineApp({
  id: "surveys",
  messages: surveysMessages,
  category: "streams",
  layer: "streams",
  version: "1.0.0",
  permissions: [
    "registry.acquisitions.get", "registry.assets.get", "registry.datasets.create", "registry.datasets.get",
    "registry.instruments.get", "registry.links.get", "registry.network.read", "registry.network.readPreciseLocation",
    "registry.records.write", "registry.sites.get", "registry.sites.readPreciseLocation", "registry.stations.get",
    "registry.stations.readPreciseLocation", "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: ClipboardList,
  keywords: ["datasets", "manual readings", "campaigns", "gnss", "edm"],
  routes: [
    { path: "", element: <SurveysPage section="datasets" /> },
    { path: "readings", element: <SurveysPage section="readings" /> },
  ],
  navigation: [
    { text: "navDatasets", path: "" },
    { text: "navReadings", path: "readings" },
  ],
});
