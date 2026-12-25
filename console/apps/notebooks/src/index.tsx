import { lazy } from "react";
import { NotebookPen } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { notebooksMessages } from "./messages";

const NotebooksPage = lazy(() => import("./NotebooksPage").then((m) => ({ default: m.NotebooksPage })));

export const app = defineApp({
  id: "notebooks",
  messages: notebooksMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  // What a notebook may do with its person's access: read stations, streams, waveforms, events and catalogues, and
  // pick in catalogues. A call passes only when the person holds the permission too.
  permissions: [
    "registry.network.read", "registry.volcanoes.get", "registry.stations.get", "registry.sites.get",
    "fdsnws.stations.read", "fdsnws.streams.read", "wavearchive.archive.read", "dataapi.observations.read",
    "dataapi.segments.read", "qc.stations.read", "qc.streams.read", "events.catalogues.list", "events.catalogues.get",
    "events.eventTypes.list", "events.events.get", "events.events.create", "events.events.update", "events.events.propose",
    "events.assessments.read",
  ],
  icon: NotebookPen,
  keywords: ["jupyter", "python", "notebook", "analysis", "research", "obspy"],
  contentWidth: "full",
  // JupyterLab fills the page: no app menu, no breadcrumbs; the page's toolbar is the way back.
  routes: [{ path: "", element: <NotebooksPage />, layout: "workspace" }],
});
