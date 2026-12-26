import { lazy } from "react";
import { History } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { auditMessages } from "./messages";

const AuditPage = lazy(() => import("./AuditPage").then((m) => ({ default: m.AuditPage })));

export const app = defineApp({
  id: "audit",
  messages: auditMessages,
  category: "platform",
  layer: "platform",
  version: "1.0.0",
  permissions: [
    "iam.audit.read", "iam.audit.verify", "registry.acquisitions.get", "registry.assets.get", "registry.changes.verify",
    "registry.datasets.get", "registry.instruments.get", "registry.links.get", "registry.network.read",
    "registry.network.readPreciseLocation", "registry.sites.get", "registry.sites.readPreciseLocation",
    "registry.stations.get", "registry.stations.readPreciseLocation", "registry.volcanoes.get",
    "registry.volcanoes.readPreciseLocation",
  ],
  icon: History,
  keywords: ["change log", "history", "audit trail"],
  density: "compact",
  routes: [{ path: "", element: <AuditPage /> }],
});
