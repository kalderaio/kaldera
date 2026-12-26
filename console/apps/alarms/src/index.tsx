import { lazy } from "react";
import { Siren } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { alarmsMessages } from "./messages";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const BoardPage = named(() => import("./board/BoardPage"), "BoardPage");
const AlarmPage = named(() => import("./alarm/AlarmPage"), "AlarmPage");
const RotaPage = named(() => import("./rota/RotaPage"), "RotaPage");
const AnalyticsPage = named(() => import("./analytics/AnalyticsPage"), "AnalyticsPage");
const DrillsPage = named(() => import("./drills/DrillsPage"), "DrillsPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

/** Alarms from the platform's services in one place, routed to whoever is on duty and escalated until acknowledged. */
export const app = defineApp({
  id: "alarms",
  messages: alarmsMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "alarms.alarms.read", "alarms.alarms.respond", "alarms.alarms.raise", "alarms.rota.read", "alarms.rota.update", "alarms.settings.update", "alarms.drills.run",
    "registry.network.read", "lahar.status.read",
  ],
  icon: Siren,
  keywords: ["alarm", "alarms", "on call", "on-call", "rota", "roster", "duty", "escalation", "pager", "shelve", "acknowledge", "drill", "test alarm", "latihan", "uji alarm", "piket", "jadwal jaga", "eskalasi", "peringatan"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLifecycleTitle", body: "helpLifecycleBody" },
      { title: "helpRotaTitle", body: "helpRotaBody" },
      { title: "helpEscalationTitle", body: "helpEscalationBody" },
      { title: "helpDrillsTitle", body: "helpDrillsBody" },
      { title: "helpAnalyticsTitle", body: "helpAnalyticsBody" },
    ],
  },
  routes: [
    { path: "", element: <BoardPage />, density: "compact" },
    { path: "a/:id", element: <AlarmPage /> },
    { path: "rota", element: <RotaPage /> },
    { path: "analytics", element: <AnalyticsPage /> },
    { path: "drills", element: <DrillsPage /> },
    { path: "settings", element: <SettingsPage /> },
  ],
  navigation: [
    { text: "navBoard", path: "", end: true },
    { text: "navRota", path: "rota" },
    { text: "navAnalytics", path: "analytics" },
    { text: "navDrills", path: "drills" },
    { text: "navSettings", path: "settings" },
  ],
});
