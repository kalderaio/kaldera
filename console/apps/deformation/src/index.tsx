import { lazy, type ReactNode } from "react";
import { Mountain } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { PerVolcano as PerVolcanoState } from "@openkaldera/registry/volcanoes";
import { deformationMessages } from "./messages";
import "./deformation.css";

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const HasNetwork = lazy(() => import("./shared/HasNetwork").then((m) => ({ default: m.HasNetwork })));
const OverviewPage = page(() => import("./overview/OverviewPage"), "OverviewPage");
const GnssPage = page(() => import("./gnss/GnssPage"), "GnssPage");
const BaselinesPage = page(() => import("./baselines/BaselinesPage"), "BaselinesPage");
const TiltPage = page(() => import("./tilt/TiltPage"), "TiltPage");
const SurveysPage = page(() => import("./surveys/SurveysPage"), "SurveysPage");
const InsarPage = page(() => import("./insar/InsarPage"), "InsarPage");
const SourcePage = page(() => import("./source/SourcePage"), "SourcePage");
const EventsPage = page(() => import("./events/EventsPage"), "EventsPage");
const NetworkSettingsPage = page(() => import("./settings/NetworkSettingsPage"), "NetworkSettingsPage");

/** A page starts afresh on another volcano (its chosen stations and lines belong to the last one), and says when the volcano has no network. */
function PerVolcano({ children }: { children: ReactNode }) {
  return (
    <PerVolcanoState>
      <HasNetwork>{children}</HasNetwork>
    </PerVolcanoState>
  );
}

export const app = defineApp({
  id: "deformation",
  messages: deformationMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "registry.network.read", "dataapi.observations.read",
    "deformation.solutions.read", "deformation.annotations.update", "deformation.surveys.record", "deformation.models.run", "deformation.models.prefer",
    "deformation.settings.read", "deformation.settings.update",
    "thermal.data.read", "thermal.insar.import",
  ],
  icon: Mountain,
  keywords: ["deformation", "gnss", "gps", "tilt", "edm", "baseline", "inflation", "mogi", "insar", "sentinel-1", "licsbas", "deformasi", "inflasi"],
  // Time series and maps use every pixel; the analysis views fill the viewport and carry their own view switcher.
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpStateTitle", body: "helpStateBody", pages: [""] },
      { title: "helpReferenceTitle", body: "helpReferenceBody", pages: ["gnss"] },
      { title: "helpVelocityTitle", body: "helpVelocityBody", pages: ["gnss"] },
      { title: "helpEventsTitle", body: "helpEventsBody", pages: ["events"] },
      { title: "helpBaselineTitle", body: "helpBaselineBody", pages: ["baselines"] },
      { title: "helpTiltTitle", body: "helpTiltBody", pages: ["tilt"] },
      { title: "helpTiltNoiseTitle", body: "helpTiltNoiseBody", pages: ["tilt"] },
      { title: "helpInsarTitle", body: "helpInsarBody", pages: ["insar"] },
      { title: "helpInsarNoiseTitle", body: "helpInsarNoiseBody", pages: ["insar"] },
      { title: "helpModelTitle", body: "helpModelBody", pages: ["model"] },
    ],
  },
  density: "compact",
  volcano: true,
  routes: [
    { path: "", element: <PerVolcano><OverviewPage /></PerVolcano> },
    { path: "gnss", element: <PerVolcano><GnssPage /></PerVolcano>, layout: "workspace" },
    { path: "baselines", element: <PerVolcano><BaselinesPage /></PerVolcano>, layout: "workspace" },
    { path: "tilt", element: <PerVolcano><TiltPage /></PerVolcano>, layout: "workspace" },
    { path: "surveys", element: <PerVolcano><SurveysPage /></PerVolcano> },
    { path: "insar", element: <PerVolcano><InsarPage /></PerVolcano>, layout: "workspace" },
    { path: "model", element: <PerVolcano><SourcePage /></PerVolcano>, layout: "workspace" },
    { path: "events", element: <PerVolcano><EventsPage /></PerVolcano> },
    { path: "network", element: <NetworkSettingsPage />, density: "comfortable", volcano: false },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { type: "section", text: "navMeasurements", items: [
      { text: "navGnss", path: "gnss" },
      { text: "navBaselines", path: "baselines" },
      { text: "navTilt", path: "tilt" },
      { text: "navSurveys", path: "surveys" },
      { text: "navInsar", path: "insar" },
    ] },
    { type: "section", text: "navInterpretation", items: [
      { text: "navModel", path: "model" },
      { text: "navEvents", path: "events" },
    ] },
    { text: "navNetwork", path: "network" },
  ],
});
