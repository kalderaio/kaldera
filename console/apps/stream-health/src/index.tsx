import { lazy } from "react";
import { Activity } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { streamHealthMessages } from "./messages";

const HealthSettingsPage = lazy(() => import("./settings/HealthSettingsPage").then((m) => ({ default: m.HealthSettingsPage })));
const QcTuningPage = lazy(() => import("./settings/QcTuningPage").then((m) => ({ default: m.QcTuningPage })));
const StreamHealthPage = lazy(() => import("./page/StreamHealthPage").then((m) => ({ default: m.StreamHealthPage })));

export const app = defineApp({
  id: "stream-health",
  contentWidth: "full",
  messages: streamHealthMessages,
  category: "streams",
  layer: "streams",
  version: "1.0.0",
  permissions: [
    "device.stations.getStatus", "device.status.read", "health.platform.read", "health.settings.read", "health.settings.update", "ingest.watermarks.read",
    "qc.noise.backfill", "qc.settings.read", "qc.settings.update", "qc.streams.read", "wavearchive.archive.read",
  ],
  icon: Activity,
  keywords: ["health", "watermark", "latency", "incident", "root cause", "hop", "kesehatan", "insiden"],
  help: {
    summary: "helpSummary",
    topics: [{ title: "helpHopsTitle", body: "helpHopsBody", pages: [""] }, { title: "helpRootTitle", body: "helpRootBody", pages: [""] }, { title: "helpQualityTitle", body: "helpQualityBody", pages: [""] }],
  },
  routes: [
    { path: "", element: <StreamHealthPage />, density: "compact" },
    { path: "rules", element: <HealthSettingsPage /> },
    { path: "qc-tuning", element: <QcTuningPage /> },
  ],
  navigation: [
    { text: "navHealth", path: "" },
    { text: "navRules", path: "rules" },
    { text: "navQc", path: "qc-tuning" },
  ],
});
