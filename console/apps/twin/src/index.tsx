import { lazy } from "react";
import { Boxes } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { twinMessages } from "./messages";

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const NetworkPage = page(() => import("./network/NetworkPage"), "NetworkPage");
const StationsPage = page(() => import("./stations/StationsPage"), "StationsPage");
const StationTwinPage = page(() => import("./station/StationTwinPage"), "StationTwinPage");
const ImpactPage = page(() => import("./impact/ImpactPage"), "ImpactPage");
const ForecastsPage = page(() => import("./forecasts/ForecastsPage"), "ForecastsPage");
const ChangesPage = page(() => import("./changes/ChangesPage"), "ChangesPage");
const VolcanoIndex = page(() => import("./volcano/VolcanoTwinPage"), "VolcanoIndex");
const VolcanoTwinPage = page(() => import("./volcano/VolcanoTwinPage"), "VolcanoTwinPage");
const ForwardPage = page(() => import("./volcano/ForwardPage"), "ForwardPage");

export const app = defineApp({
  id: "twin",
  messages: twinMessages,
  category: "field-infrastructure",
  layer: "field-infrastructure",
  version: "0.1.0",
  permissions: [
    "twin.state.read", "twin.impact.simulate", "twin.scenarios.list", "twin.scenarios.update", "twin.forecasts.read", "twin.predictions.update",
    "twin.stations.read", "twin.sites.read", "twin.links.read", "twin.assets.read", "events.catalogues.get",
    "registry.network.read", "device.status.read", "device.desiredState.get", "qc.streams.read", "qc.stations.read",
    "planner.maintenance.list", "planner.tasks.list", "planner.tasks.create",
    "twin.volcanoes.read", "twin.forwardRuns.list", "twin.forwardRuns.update", "deformation.solutions.read", "fdsnws.streams.read", "events.assessments.read", "thermal.data.read",
  ],
  icon: Boxes,
  keywords: ["twin", "digital twin", "replay", "as of", "impact", "what if", "forecast", "predictive maintenance", "dependency", "kembaran digital", "dampak", "prakiraan", "volcano", "hypocentre", "mogi", "okada", "forward model", "gunung api", "model maju"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpAsOfTitle", body: "helpAsOfBody", pages: [""] },
      { title: "helpImpactTitle", body: "helpImpactBody", pages: ["impact"] },
      { title: "helpCoverageTitle", body: "helpCoverageBody", pages: ["impact"] },
      { title: "helpForecastTitle", body: "helpForecastBody", pages: ["forecasts"] },
      { title: "helpVolcanoTitle", body: "helpVolcanoBody", pages: ["volcano/:id"] },
      { title: "helpForwardTitle", body: "helpForwardBody", pages: ["volcano/:id/models"] },
    ],
  },
  routes: [
    { path: "", element: <NetworkPage /> },
    { path: "stations", element: <StationsPage /> },
    { path: "stations/:id", element: <StationTwinPage />, title: "stationTitle" },
    { path: "impact", element: <ImpactPage /> },
    { path: "forecasts", element: <ForecastsPage /> },
    { path: "changes", element: <ChangesPage /> },
    { path: "volcano", element: <VolcanoIndex />, volcano: true },
    { path: "volcano/:id", element: <VolcanoTwinPage />, title: "vTitle", volcano: "path" },
    { path: "volcano/:id/models", element: <ForwardPage />, title: "fTitle", volcano: "path" },
  ],
  navigation: [
    { text: "navNetwork", path: "", end: true },
    { text: "navStations", path: "stations" },
    { type: "section", text: "navAnalysis", items: [
      { text: "navImpact", path: "impact" },
      { text: "navForecasts", path: "forecasts" },
      { text: "navChanges", path: "changes" },
    ] },
    { text: "navVolcano", path: "volcano" },
  ],
});
