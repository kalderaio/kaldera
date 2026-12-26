import { lazy, type ReactNode } from "react";
import { Binoculars } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { obslogMessages } from "./messages";
import { Frame } from "./shared/Frame";
import type { ObslogPermission } from "./shared/perms";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./log/OverviewPage"), "OverviewPage");
const LogPage = named(() => import("./log/LogPage"), "LogPage");
const EntryPage = named(() => import("./log/EntryPage"), "EntryPage");
const ShiftPage = named(() => import("./log/ShiftPage"), "ShiftPage");
const ReportsPage = named(() => import("./reports/ReportsPage"), "ReportsPage");
const ReportPage = named(() => import("./reports/ReportPage"), "ReportPage");
const PrintPage = named(() => import("./reports/PrintPage"), "PrintPage");
const TemplatePage = named(() => import("./settings/TemplatePage"), "TemplatePage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

const page = (need: ObslogPermission, el: ReactNode) => <Frame need={need}>{el}</Frame>;

/** The observation log at the posts and the periodic reports drafted from the platform's data, signed by a second person and published. */
export const app = defineApp({
  id: "obslog",
  messages: obslogMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "obslog.log.read", "obslog.log.write", "obslog.posts.update", "obslog.reports.read", "obslog.reports.write", "obslog.reports.sign",
    "obslog.reports.publish", "dataapi.segments.read", "broadcast.contacts.list",
  ],
  icon: Binoculars,
  keywords: ["observation", "observer", "post", "shift", "plume", "avalanche", "rockfall", "incandescence", "daily report", "weekly report", "monthly report", "pos pengamatan", "pengamat", "laporan harian", "laporan mingguan", "guguran", "awan panas", "sinar api"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLogTitle", body: "helpLogBody" },
      { title: "helpReportTitle", body: "helpReportBody" },
      { title: "helpTemplateTitle", body: "helpTemplateBody" },
      { title: "helpSignTitle", body: "helpSignBody" },
      { title: "helpLevelTitle", body: "helpLevelBody" },
    ],
  },
  volcano: true,
  routes: [
    { path: "", element: page("obslog.log.read", <OverviewPage />) },
    { path: "log", element: page("obslog.log.read", <LogPage />) },
    { path: "log/new", element: page("obslog.log.write", <EntryPage />), volcano: false },
    { path: "log/entries/:id", element: page("obslog.log.read", <EntryPage />), volcano: false },
    { path: "shifts/:id", element: page("obslog.log.read", <ShiftPage />) },
    { path: "reports", element: page("obslog.reports.read", <ReportsPage />) },
    { path: "reports/:id", element: page("obslog.reports.read", <ReportPage />), layout: "workspace" },
    { path: "reports/:id/print", element: page("obslog.reports.read", <PrintPage />), volcano: false },
    { path: "settings/template", element: page("obslog.posts.update", <TemplatePage />), layout: "workspace" },
    { path: "settings", element: page("obslog.reports.read", <SettingsPage />) },
  ],
  navigation: [
    { text: "navLog", path: "", end: true },
    { text: "navShifts", path: "log" },
    { text: "navReports", path: "reports" },
    { text: "navSettings", path: "settings" },
  ],
});
