import { lazy } from "react";
import { Wind } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { gasMessages } from "./messages";
import "./gas.css";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./overview/OverviewPage"), "OverviewPage");
const DoasPage = named(() => import("./doas/DoasPage"), "DoasPage");
const MultigasPage = named(() => import("./multigas/MultigasPage"), "MultigasPage");
const CampaignsPage = named(() => import("./campaigns/CampaignsPage"), "CampaignsPage");
const CampaignPage = named(() => import("./campaigns/CampaignPage"), "CampaignPage");
const TrendsPage = named(() => import("./trends/TrendsPage"), "TrendsPage");
const ImportPage = named(() => import("./import/ImportPage"), "ImportPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

/** Volcanic gas: SO2 flux from scanning DOAS and traverses, MultiGAS ratios, fumarole sampling campaigns, and gas trends beside seismicity. */
export const app = defineApp({
  id: "gas",
  messages: gasMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: ["gas.data.read", "gas.data.review", "gas.data.import", "gas.samples.update", "gas.settings.update", "registry.network.read"],
  icon: Wind,
  keywords: ["gas", "so2", "sulfur dioxide", "flux", "doas", "novac", "multigas", "co2", "h2s", "fumarole", "plume", "geochemistry", "gas vulkanik", "fumarol", "sampel", "kawah", "geokimia"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpFluxTitle", body: "helpFluxBody", pages: ["doas", "trends"] },
      { title: "helpRatioTitle", body: "helpRatioBody", pages: ["multigas", "trends"] },
      { title: "helpSamplesTitle", body: "helpSamplesBody" },
      { title: "helpAlarmsTitle", body: "helpAlarmsBody" },
    ],
  },
  density: "compact",
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "doas", element: <DoasPage />, layout: "workspace" },
    { path: "multigas", element: <MultigasPage />, layout: "workspace" },
    { path: "campaigns", element: <CampaignsPage /> },
    { path: "campaigns/:id", element: <CampaignPage /> },
    { path: "trends", element: <TrendsPage />, layout: "workspace" },
    { path: "import", element: <ImportPage />, contentWidth: "form", density: "comfortable" },
    { path: "settings", element: <SettingsPage />, density: "comfortable" },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navDoas", path: "doas" },
    { text: "navMultigas", path: "multigas" },
    { text: "navCampaigns", path: "campaigns" },
    { text: "navTrends", path: "trends" },
    { text: "navImport", path: "import" },
    { text: "navSettings", path: "settings" },
  ],
});
