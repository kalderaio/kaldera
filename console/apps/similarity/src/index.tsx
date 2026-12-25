import { lazy } from "react";
import { Repeat } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { similarityMessages } from "./messages";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const FamiliesPage = named(() => import("./families/FamiliesPage"), "FamiliesPage");
const FamilyPage = named(() => import("./families/FamilyPage"), "FamilyPage");
const TemplatesPage = named(() => import("./templates/TemplatesPage"), "TemplatesPage");
const RunPage = named(() => import("./templates/RunPage"), "RunPage");

/** Repeating earthquakes: multiplet families, their waveforms and CC matrix, family rates beside RSAM, and template matching. */
export const app = defineApp({
  id: "similarity",
  messages: similarityMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: ["similarity.families.read", "similarity.families.update", "similarity.templates.update", "similarity.detections.retract", "fdsnws.streams.read"],
  icon: Repeat,
  keywords: ["multiplet", "repeating earthquakes", "family", "families", "cross-correlation", "template matching", "matched filter", "similarity", "gempa berulang", "keluarga", "korelasi silang", "pencocokan templat"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLinkTitle", body: "helpLinkBody", pages: ["", "families/:id"] },
      { title: "helpMatchTitle", body: "helpMatchBody", pages: ["matching", "runs/:id"] },
      { title: "helpAlarmTitle", body: "helpAlarmBody", pages: [""] },
    ],
  },
  density: "compact",
  volcano: true,
  routes: [
    { path: "", element: <FamiliesPage /> },
    { path: "families/:id", element: <FamilyPage /> },
    { path: "matching", element: <TemplatesPage /> },
    { path: "runs/:id", element: <RunPage /> },
  ],
  navigation: [
    { text: "navFamilies", path: "", end: true },
    { text: "navMatching", path: "matching" },
  ],
});
