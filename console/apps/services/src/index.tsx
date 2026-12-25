import { lazy } from "react";
import { Server } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { servicesMessages } from "./messages";

const Services = lazy(() => import("./Services").then((m) => ({ default: m.Services })));
const VersionsPage = lazy(() => import("./VersionsPage").then((m) => ({ default: m.VersionsPage })));

export const app = defineApp({
  id: "services",
  messages: servicesMessages,
  category: "data-services",
  layer: "data-services",
  version: "1.0.0",
  permissions: ["health.platform.read"],
  icon: Server,
  keywords: ["ingest", "projector", "data api", "device", "iam", "health", "status", "version", "release", "skew"],
  help: {
    summary: "helpSummary",
    topics: [{ title: "helpReadyTitle", body: "helpReadyBody" }, { title: "helpWhoTitle", body: "helpWhoBody" }],
  },
  density: "compact",
  routes: [
    { path: "", element: <Services /> },
    { path: "versions", element: <VersionsPage /> },
  ],
  navigation: [
    { text: "navHealth", path: "", end: true },
    { text: "navVersions", path: "versions" },
  ],
});
