import { lazy } from "react";
import { PackageCheck } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { updatesMessages } from "./messages";

const RolloutsPage = lazy(() => import("./rollouts/RolloutsPage").then((m) => ({ default: m.RolloutsPage })));
const RolloutPage = lazy(() => import("./rollouts/RolloutsPage").then((m) => ({ default: m.RolloutPage })));
const ProgramsPage = lazy(() => import("./programs/ProgramsPage").then((m) => ({ default: m.ProgramsPage })));
const ProgramPage = lazy(() => import("./programs/ProgramPage").then((m) => ({ default: m.ProgramPage })));
const ReleasesPage = lazy(() => import("./releases/ReleasesPage").then((m) => ({ default: m.ReleasesPage })));

export const app = defineApp({
  id: "updates",
  messages: updatesMessages,
  category: "acquisition",
  layer: "acquisition",
  version: "1.0.0",
  permissions: [
    "device.stations.getStatus", "device.status.read", "fleet.assignments.update", "fleet.releases.delete",
    "fleet.releases.list", "fleet.rollouts.create", "fleet.rollouts.list", "fleet.rollouts.update",
  ],
  icon: PackageCheck,
  keywords: ["agent", "update", "upgrade", "release", "rollout", "canary", "firmware", "build", "fleet", "program", "sdk", "bundle", "pembaruan", "rilis", "peluncuran"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpHaltTitle", body: "helpHaltBody" },
      { title: "helpAbortTitle", body: "helpAbortBody" },
      { title: "helpUploadTitle", body: "helpUploadBody" },
      { title: "helpProgramsTitle", body: "helpProgramsBody" },
    ],
  },
  routes: [
    { path: "", element: <RolloutsPage /> },
    { path: "rollouts/:id", element: <RolloutPage /> },
    { path: "releases", element: <ReleasesPage /> },
    { path: "programs", element: <ProgramsPage /> },
    { path: "programs/:name", element: <ProgramPage /> },
  ],
  navigation: [
    { text: "navRollouts", path: "", end: true },
    { text: "navReleases", path: "releases" },
    { text: "navPrograms", path: "programs" },
  ],
});
