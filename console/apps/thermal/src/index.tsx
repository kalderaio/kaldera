import { lazy } from "react";
import { Thermometer } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { thermalMessages } from "./messages";
import "./thermal.css";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./overview/OverviewPage"), "OverviewPage");
const CameraPage = named(() => import("./camera/CameraPage"), "CameraPage");
const HotspotsPage = named(() => import("./hotspots/HotspotsPage"), "HotspotsPage");
const ImportPage = named(() => import("./import/ImportPage"), "ImportPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

/** Thermal monitoring: thermal cameras with temperature regions and baselines, and satellite hotspots with radiative power. */
export const app = defineApp({
  id: "thermal",
  messages: thermalMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: ["thermal.data.read", "thermal.cameras.update", "thermal.hotspots.import", "thermal.insar.import", "thermal.settings.update", "registry.network.read"],
  icon: Thermometer,
  keywords: ["thermal", "temperature", "infrared", "hotspot", "firms", "modis", "viirs", "vrp", "radiative power", "lava dome", "termal", "suhu", "inframerah", "titik panas", "kubah lava"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpRegionsTitle", body: "helpRegionsBody", pages: ["", "cameras/:sid"] },
      { title: "helpBaselineTitle", body: "helpBaselineBody", pages: ["", "cameras/:sid"] },
      { title: "helpHotspotsTitle", body: "helpHotspotsBody", pages: ["hotspots"] },
      { title: "helpAlarmsTitle", body: "helpAlarmsBody" },
    ],
  },
  density: "compact",
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "cameras/:sid", element: <CameraPage /> },
    { path: "hotspots", element: <HotspotsPage /> },
    { path: "import", element: <ImportPage />, contentWidth: "form", density: "comfortable", volcano: false },
    { path: "settings", element: <SettingsPage />, density: "comfortable" },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navHotspots", path: "hotspots" },
    { text: "navImport", path: "import" },
    { text: "navSettings", path: "settings" },
  ],
});
