import { lazy, type ReactNode } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { Frame } from "./Frame";
import { correlateMessages } from "./messages";
import "./correlate.css";

const BoardsPage = lazy(() => import("./list/BoardsPage").then((m) => ({ default: m.BoardsPage })));
const NewBoardPage = lazy(() => import("./board/BoardPage").then((m) => ({ default: m.NewBoardPage })));
const BoardPage = lazy(() => import("./board/BoardPage").then((m) => ({ default: m.BoardPage })));

const page = (el: ReactNode) => <Frame>{el}</Frame>;

/** Any of the platform's measurements on one time axis: what moves together, at what delay, kept as boards and templates. */
export const app = defineApp({
  id: "correlate",
  messages: correlateMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "obslog.boards.read", "obslog.boards.write", "obslog.boards.manage", "obslog.log.read", "events.catalogues.get", "events.eventTypes.list", "events.assessments.read",
    "events.eruptions.read", "fdsnws.streams.read", "deformation.solutions.read", "gas.data.read", "thermal.data.read", "lahar.status.read", "infrasound.arrays.read",
    "forecast.data.read", "planner.maintenance.list", "registry.network.read",
  ],
  icon: ChartNoAxesCombined,
  keywords: ["correlation", "compare", "multi-parameter", "timeline", "chart", "graph", "dashboard", "board", "template", "lag", "relationship", "korelasi", "bandingkan", "multiparameter", "grafik", "papan", "templat", "jeda", "hubungan"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpStartTitle", body: "helpStartBody" },
      { title: "helpRelationTitle", body: "helpRelationBody" },
      { title: "helpEvidenceTitle", body: "helpEvidenceBody" },
      { title: "helpDriftTitle", body: "helpDriftBody" },
      { title: "helpTemplateTitle", body: "helpTemplateBody" },
      { title: "helpValuesTitle", body: "helpValuesBody" },
    ],
  },
  volcano: true,
  routes: [
    { path: "", element: page(<BoardsPage />) },
    { path: "new", element: page(<NewBoardPage />), layout: "workspace" },
    { path: "boards/:id", element: page(<BoardPage />), layout: "workspace", volcano: false },
  ],
});
