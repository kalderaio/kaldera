import { lazy } from "react";
import { Signal } from "lucide-react";
import { defineApp } from "@kalderaio/app-sdk";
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
  routes: [
    { path: "", element: <RsamPage /> },
    { path: "sources", element: <SourcesPage />, contentWidth: "full" },
    { path: "sources/calibration", element: <CalibrationPage />, contentWidth: "full" },
  ],
  navigation: [
    { text: "navRsam", path: "", end: true },
    { text: "navSources", path: "sources", end: true },
    { text: "navCalibration", path: "sources/calibration" },
  ],
});
