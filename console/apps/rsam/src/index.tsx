import { lazy } from "react";
import { Signal } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { rsamMessages } from "./messages";

const RsamPage = lazy(() => import("./RsamPage").then((m) => ({ default: m.RsamPage })));
const SourcesPage = lazy(() => import("./asl/SourcesPage").then((m) => ({ default: m.SourcesPage })));
const CalibrationPage = lazy(() => import("./asl/CalibrationPage").then((m) => ({ default: m.CalibrationPage })));

export const app = defineApp({
  id: "rsam",
  messages: rsamMessages,
  category: "applications",
  layer: "applications",
  version: "1.1.0",
  permissions: ["fdsnws.streams.read", "asl.sources.read", "asl.calibrations.run", "events.settings.update", "events.catalogues.get", "lahar.status.read", "obslog.log.read"],
  icon: Signal,
  keywords: ["rsam", "ssam", "amplitude", "spectral", "spectrogram", "frequency index", "dsar", "seismic", "tremor", "unrest", "asl", "source location", "reduced displacement", "site factor", "coda", "amplitudo", "spektrum", "spektrogram", "lokasi sumber", "perpindahan tereduksi"],
  density: "compact",
  help: {
    summary: "appDescription",
    topics: [
      { title: "explainSsamTitle", body: "explainSsamBody", pages: [""] },
      { title: "explainRsamTitle", body: "explainRsamBody", pages: [""] },
      { title: "explainFiTitle", body: "explainFiBody", pages: [""] },
      { title: "explainDsarTitle", body: "explainDsarBody", pages: [""] },
      { title: "explainDrTitle", body: "explainDrBody", pages: [""] },
      { title: "explainReadingTitle", body: "explainReadingBody", pages: [""] },
      { title: "explainSummaryTitle", body: "summaryDetail", pages: [""] },
      { title: "explainSourceTitle", body: "explainSourceBody", pages: ["sources"] },
      { title: "explainMisfitTitle", body: "explainMisfitBody", pages: ["sources"] },
      { title: "explainSiteTitle", body: "explainSiteBody", pages: ["sources/calibration"] },
    ],
  },
  routes: [
    { path: "", element: <RsamPage />, layout: "workspace", contentWidth: "full" },
    { path: "sources", element: <SourcesPage />, contentWidth: "full", volcano: true },
    { path: "sources/calibration", element: <CalibrationPage />, contentWidth: "full", volcano: true },
  ],
  navigation: [
    { text: "navRsam", path: "", end: true },
    { text: "navSources", path: "sources", end: true },
    { text: "navCalibration", path: "sources/calibration" },
  ],
});
