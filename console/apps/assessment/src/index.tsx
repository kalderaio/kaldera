import { lazy } from "react";
import { ClipboardCheck } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { assessmentMessages } from "./messages";

const OverviewPage = lazy(() => import("./overview/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const ReportsPage = lazy(() => import("./reports/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const NewPage = lazy(() => import("./new/NewPage").then((m) => ({ default: m.NewPage })));
const EditorPage = lazy(() => import("./editor/EditorPage").then((m) => ({ default: m.EditorPage })));
const PrintPage = lazy(() => import("./print/PrintPage").then((m) => ({ default: m.PrintPage })));

/** Activity assessment: reports on each volcano from the catalogue's evidence, their review, and the alert level. */
export const app = defineApp({
  id: "assessment",
  messages: assessmentMessages,
  category: "applications",
  layer: "applications",
  version: "1.0.0",
  permissions: [
    "events.assessments.read", "events.assessments.review", "events.assessments.write", "events.catalogues.get",
    "events.eventTypes.list", "iam.settings.read", "obslog.log.read", "obslog.reports.read",
  ],
  icon: ClipboardCheck,
  keywords: ["assessment", "report", "daily report", "weekly report", "alert level", "level", "normal", "waspada", "siaga", "awas", "penilaian", "laporan", "laporan harian", "tingkat aktivitas", "status gunung"],
  volcano: true,
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "reports", element: <ReportsPage /> },
    { path: "reports/:id", element: <EditorPage /> },
    { path: "reports/:id/print", element: <PrintPage />, volcano: false },
    { path: "new", element: <NewPage /> },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navReports", path: "reports" },
    { text: "navNew", path: "new" },
  ],
});
