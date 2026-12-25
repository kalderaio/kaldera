import { lazy } from "react";
import { TrendingUp } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { forecastMessages } from "./messages";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./overview/OverviewPage"), "OverviewPage");
const RulesPage = named(() => import("./rules/RulesPage"), "RulesPage");
const FfmPage = named(() => import("./ffm/FfmPage"), "FfmPage");
const DvvPage = named(() => import("./dvv/DvvPage"), "DvvPage");

/** Decision support across disciplines: multi-parameter alarm criteria with back-tests, failure forecasts and dv/v. */
export const app = defineApp({
  id: "forecast",
  messages: forecastMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "forecast.data.read",
    "forecast.fits.update",
    "forecast.settings.update",
    "alarms.alarms.read",
    "alarms.settings.update",
    "events.catalogues.get",
    "deformation.solutions.read",
  ],
  icon: TrendingUp,
  keywords: ["forecast", "failure forecast", "ffm", "inverse rate", "voight", "dv/v", "ambient noise", "velocity change", "criteria", "back-test", "multi-parameter", "prakiraan", "peramalan", "derau ambien", "kriteria", "uji balik"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpRulesTitle", body: "helpRulesBody", pages: ["rules"] },
      { title: "helpFfmTitle", body: "helpFfmBody", pages: ["ffm"] },
      { title: "helpDvvTitle", body: "helpDvvBody", pages: ["dvv"] },
    ],
  },
  density: "compact",
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "rules", element: <RulesPage />, density: "comfortable" },
    { path: "ffm", element: <FfmPage />, layout: "workspace" },
    { path: "dvv", element: <DvvPage />, layout: "workspace" },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navRules", path: "rules" },
    { text: "navFfm", path: "ffm" },
    { text: "navDvv", path: "dvv" },
  ],
});
