import { lazy, type ReactNode } from "react";
import { Plane } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { aviationMessages } from "./messages";
import { Frame } from "./shared/Frame";
import type { AviationPermission } from "./shared/perms";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const OverviewPage = named(() => import("./overview/OverviewPage"), "OverviewPage");
const ComposePage = named(() => import("./compose/ComposePage"), "ComposePage");
const NoticesPage = named(() => import("./notices/NoticesPage"), "NoticesPage");
const NoticePage = named(() => import("./notices/NoticePage"), "NoticePage");
const PrintPage = named(() => import("./notices/PrintPage"), "PrintPage");
const ObservationsPage = named(() => import("./observations/ObservationsPage"), "ObservationsPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

const page = (need: AviationPermission, el: ReactNode) => <Frame need={need}>{el}</Frame>;

/** Volcano Observatory Notices for Aviation: colour codes, notices in the ICAO template, approval, delivery and the observations behind them. */
export const app = defineApp({
  id: "aviation",
  messages: aviationMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "aviation.notices.list", "aviation.notices.create", "aviation.notices.approve", "aviation.notices.send", "aviation.observations.list",
    "aviation.observations.update", "aviation.settings.read", "aviation.settings.update", "registry.network.read", "events.assessments.read",
    "events.catalogues.get", "dataapi.segments.read", "fdsnws.streams.read", "broadcast.contacts.list", "broadcast.contacts.update",
    "broadcast.messages.list", "broadcast.messages.create", "broadcast.messages.approve", "broadcast.messages.send", "broadcast.channels.list",
  ],
  icon: Plane,
  keywords: ["vona", "aviation", "colour code", "color code", "vaac", "ash", "ash cloud", "plume", "icao", "aftn", "amhs", "airline", "atc", "penerbangan", "abu vulkanik", "kode warna"],
  contentWidth: "full",
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpCodeTitle", body: "helpCodeBody" },
      { title: "helpTemplateTitle", body: "helpTemplateBody" },
      { title: "helpApprovalTitle", body: "helpApprovalBody" },
      { title: "helpDeliveryTitle", body: "helpDeliveryBody" },
    ],
  },
  routes: [
    { path: "", element: page("aviation.notices.list", <OverviewPage />) },
    { path: "compose", element: page("aviation.notices.create", <ComposePage />) },
    { path: "compose/:id", element: page("aviation.notices.create", <ComposePage />) },
    { path: "notices", element: page("aviation.notices.list", <NoticesPage />) },
    { path: "notices/:id", element: page("aviation.notices.list", <NoticePage />) },
    { path: "notices/:id/print", element: page("aviation.notices.list", <PrintPage />) },
    { path: "observations", element: page("aviation.observations.list", <ObservationsPage />), volcano: true },
    { path: "settings", element: page("aviation.settings.read", <SettingsPage />) },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navCompose", path: "compose" },
    { text: "navNotices", path: "notices" },
    { text: "navObservations", path: "observations" },
    { text: "navSettings", path: "settings" },
  ],
});
