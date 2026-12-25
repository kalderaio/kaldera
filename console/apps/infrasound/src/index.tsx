import { lazy } from "react";
import { Ear } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { infrasoundMessages } from "./messages";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const OverviewPage = named(() => import("./OverviewPage"), "OverviewPage");
const SettingsPage = named(() => import("./SettingsPage"), "SettingsPage");

/** Infrasound arrays: back-azimuth and apparent velocity in sliding windows, explosions and degassing from the vent. */
export const app = defineApp({
  id: "infrasound",
  messages: infrasoundMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: ["infrasound.arrays.read", "infrasound.settings.read", "infrasound.settings.update"],
  icon: Ear,
  keywords: ["infrasound", "array", "pmcc", "back-azimuth", "explosion", "degassing", "acoustic", "infrasonik", "letusan", "ledakan"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpPmccTitle", body: "helpPmccBody", pages: [""] },
      { title: "helpDetectTitle", body: "helpDetectBody", pages: [""] },
      { title: "helpReducedTitle", body: "helpReducedBody", pages: [""] },
      { title: "helpAsrTitle", body: "helpAsrBody", pages: [""] },
    ],
  },
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage />, density: "compact", layout: "workspace", contentWidth: "full" },
    { path: "settings", element: <SettingsPage />, volcano: false },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navSettings", path: "settings" },
  ],
});
