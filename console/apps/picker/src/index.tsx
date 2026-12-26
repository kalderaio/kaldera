import { lazy } from "react";
import { AudioLines } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { PerVolcano } from "@openkaldera/registry/volcanoes";
import { pickerMessages } from "./messages";
import { PICKER_SHORTCUTS } from "./picker/shortcuts";

const PickerPage = lazy(() => import("./picker/PickerPage").then((m) => ({ default: m.PickerPage })));
const EventsPage = lazy(() => import("./events/EventsPage").then((m) => ({ default: m.EventsPage })));
const EventPage = lazy(() => import("./events/EventPage").then((m) => ({ default: m.EventPage })));
const AlertsPage = lazy(() => import("./alerts/AlertsPage").then((m) => ({ default: m.AlertsPage })));
const HypocentresPage = lazy(() => import("./hypocentres/HypocentresPage").then((m) => ({ default: m.HypocentresPage })));
const ClassifierPage = lazy(() => import("./classifier/ClassifierPage").then((m) => ({ default: m.ClassifierPage })));
const CataloguesPage = lazy(() => import("./catalogues/CataloguesPage").then((m) => ({ default: m.CataloguesPage })));
const CataloguePage = lazy(() => import("./catalogues/CataloguePage").then((m) => ({ default: m.CataloguePage })));
const ComparePage = lazy(() => import("./catalogues/ComparePage").then((m) => ({ default: m.ComparePage })));
const MatchPage = lazy(() => import("./catalogues/MatchPage").then((m) => ({ default: m.MatchPage })));
const ImportPage = lazy(() => import("./catalogues/ImportPage").then((m) => ({ default: m.ImportPage })));
const SeismicityPage = lazy(() => import("./seismicity/SeismicityPage").then((m) => ({ default: m.SeismicityPage })));

/** Seismic event analysis: picking on the helicorder and seismogram, the catalogue, and seismicity. */
export const app = defineApp({
  id: "picker",
  messages: pickerMessages,
  category: "applications",
  layer: "applications",
  version: "1.0.0",
  permissions: [
    "dataapi.segments.read", "device.stations.getStatus", "events.alertRouting.test", "events.alerts.acknowledge",
    "events.alerts.read", "events.catalogues.create", "events.catalogues.get", "events.catalogues.list",
    "events.catalogues.readMembers", "events.catalogues.review", "events.catalogues.update", "events.eventTypes.list", "events.events.create",
    "events.events.get", "events.events.propose", "events.events.review", "events.events.update", "events.relocations.run",
    "fdsnws.stations.read", "fdsnws.stations.readPreciseLocation", "fdsnws.streams.read", "iam.groups.list",
    "live.feeds.watch", "live.feeds.watchRestricted", "live.recordings.manage", "live.recordings.read", "live.recordings.request", "momenttensor.runs.create", "momenttensor.runs.read", "registry.network.read", "seedlink.streams.read", "similarity.families.read",
    "twin.volcanoes.read",
  ],
  icon: AudioLines,
  contentWidth: "full",
  keywords: ["picker", "picking", "events", "catalogue", "catalog", "helicorder", "seismogram", "seismicity", "energy", "VT", "MP", "rockfall", "gempa", "peristiwa", "kegempaan", "guguran", "alert", "alerts", "peringatan", "swarm", "hypocentre", "hypocenter", "3D", "topography", "topografi", "location", "depth", "hiposenter", "kedalaman", "classifier", "suggestion", "b-value", "magnitude of completeness", "Md", "Benioff", "pengklasifikasi", "saran", "training", "research", "intern", "compare", "pelatihan", "riset", "magang", "Wood-Anderson", "ML", "focal mechanism", "beachball", "first motion", "polarity", "cross-correlation", "filter bank", "ZRT", "mekanisme fokus", "polaritas", "korelasi silang"],
  volcano: true,
  routes: [
    { path: "", element: <PerVolcano><PickerPage /></PerVolcano>, layout: "workspace", density: "compact" },
    { path: "events", element: <EventsPage /> },
    { path: "events/:id", element: <EventPage /> },
    { path: "seismicity", element: <SeismicityPage />, layout: "workspace", density: "compact" },
    { path: "hypocentres", element: <HypocentresPage />, layout: "workspace", density: "compact" },
    { path: "classifier", element: <ClassifierPage /> },
    { path: "alerts", element: <AlertsPage /> },
    { path: "catalogues", element: <CataloguesPage />, density: "compact", volcano: false },
    { path: "catalogues/:id", element: <CataloguePage />, density: "compact", volcano: false },
    { path: "catalogues/:id/compare", element: <ComparePage />, density: "compact", volcano: false },
    { path: "catalogues/:id/match", element: <MatchPage />, density: "compact", volcano: false },
    { path: "catalogues/:id/import", element: <ImportPage />, volcano: false },
  ],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpScrollTitle", body: "helpScrollBody" },
      { title: "helpEventTitle", body: "helpEventBody" },
      { title: "helpFilesTitle", body: "helpFilesBody", pages: ["events"] },
      { title: "helpZoneTitle", body: "helpZoneBody" },
      { title: "helpDockTitle", body: "helpDockBody" },
      { title: "helpSuggestionTitle", body: "helpSuggestionBody", pages: ["classifier"] },
      { title: "helpAgreementTitle", body: "helpAgreementBody", pages: ["classifier"] },
      { title: "helpCountsTitle", body: "helpCountsBody", pages: ["seismicity"] },
      { title: "helpEnergyTitle", body: "helpEnergyBody", pages: ["seismicity"] },
      { title: "helpFmdTitle", body: "helpFmdBody", pages: ["seismicity"] },
      { title: "helpBValueTitle", body: "helpBValueBody", pages: ["seismicity"] },
      { title: "helpBSeriesTitle", body: "helpBSeriesBody", pages: ["seismicity"] },
      { title: "helpMdTitle", body: "helpMdBody", pages: ["seismicity"] },
      { title: "helpStrainTitle", body: "helpStrainBody", pages: ["seismicity"] },
      { title: "helpMapTitle", body: "helpMapBody", pages: ["hypocentres"] },
      { title: "help3dTitle", body: "help3dBody", pages: ["hypocentres"] },
      { title: "help3dErrorTitle", body: "help3dErrorBody", pages: ["hypocentres"] },
      { title: "helpOriginsTitle", body: "helpOriginsBody", pages: ["hypocentres"] },
      { title: "helpDepthTitle", body: "helpDepthBody", pages: ["hypocentres"] },
      { title: "helpCataloguesTitle", body: "helpCataloguesBody" },
      { title: "helpCopyTitle", body: "helpCopyBody" },
      { title: "helpCompareTitle", body: "helpCompareBody" },
      { title: "helpToolsTitle", body: "helpToolsBody" },
    ],
    shortcuts: PICKER_SHORTCUTS,
  },
  navigation: [
    { text: "navPicker", path: "", end: true },
    { text: "navEvents", path: "events" },
    { text: "navSeismicity", path: "seismicity" },
    { text: "navHypocentres", path: "hypocentres" },
    { text: "navClassifier", path: "classifier" },
    { text: "navAlerts", path: "alerts" },
    { text: "navCatalogues", path: "catalogues" },
  ],
});
