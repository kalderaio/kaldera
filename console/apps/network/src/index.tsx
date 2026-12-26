import { lazy } from "react";
import { Network } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { networkMessages } from "./messages";

const OverviewPage = lazy(() => import("./overview/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const StationsPage = lazy(() => import("./places/StationsPage").then((m) => ({ default: m.StationsPage })));
const PlacesPage = lazy(() => import("./places/PlacesPage").then((m) => ({ default: m.PlacesPage })));
const LinksPage = lazy(() => import("./links/LinksPage").then((m) => ({ default: m.LinksPage })));
const TopologyPage = lazy(() => import("./topology/TopologyPage").then((m) => ({ default: m.TopologyPage })));
const VolcanoPage = lazy(() => import("./VolcanoPage").then((m) => ({ default: m.VolcanoPage })));
const SitePage = lazy(() => import("./site/SitePage").then((m) => ({ default: m.SitePage })));

/** The observatory's places and how they connect. Old Sites & facilities addresses redirect here. */
export const app = defineApp({
  id: "network",
  messages: networkMessages,
  category: "field-infrastructure",
  layer: "field-infrastructure",
  version: "2.0.0",
  permissions: [
    "device.stations.getStatus", "device.status.read", "events.settings.read", "live.feeds.manage", "live.feeds.watch", "live.feeds.watchRestricted",
    "registry.acquisitions.get", "registry.assets.get", "registry.datasets.create", "registry.datasets.get",
    "registry.instruments.get", "registry.links.create", "registry.links.delete", "registry.links.get",
    "registry.links.update", "registry.network.read", "registry.network.readPreciseLocation", "registry.records.write",
    "registry.sites.create", "registry.sites.delete", "registry.sites.get", "registry.sites.readPreciseLocation",
    "registry.sites.update", "registry.stations.get", "registry.stations.readPreciseLocation",
    "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: Network,
  keywords: ["map", "topology", "sites", "posts", "stations", "links", "registry", "facilities", "office", "rooms", "floor plan", "radio", "retire", "peta", "pos", "stasiun", "kantor", "ruangan"],
  density: "compact",
  routes: [
    { path: "", element: <OverviewPage /> },
    { path: "stations", element: <StationsPage /> },
    { path: "places", element: <PlacesPage /> },
    { path: "links", element: <LinksPage /> },
    { path: "topology", element: <TopologyPage /> },
    { path: "sites/:id", element: <SitePage /> },
    { path: "volcanoes/:id", element: <VolcanoPage />, volcano: "path" },
  ],
  navigation: [
    { text: "navOverview", path: "", end: true },
    { text: "navStations", path: "stations" },
    { text: "navPlaces", path: "places" },
    { text: "navLinks", path: "links" },
    { text: "navTopology", path: "topology" },
  ],
  redirects: [
    { from: "/facilities", to: "/network/places" },
    { from: "/facilities/posts", to: "/network/places?kind=post" },
    { from: "/facilities/buildings", to: "/network/places?kind=office" },
  ],
});
