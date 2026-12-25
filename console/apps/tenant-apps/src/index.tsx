import { lazy } from "react";
import { AppWindow } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { tenantAppsMessages } from "./messages";

const Apps = lazy(() => import("./TenantApps").then((m) => ({ default: m.Apps })));

export const app = defineApp({
  id: "tenant-apps",
  messages: tenantAppsMessages,
  category: "applications",
  layer: "applications",
  version: "1.0.0",
  permissions: ["dataapi.apps.list"],
  icon: AppWindow,
  basePath: "/apps",
  keywords: ["research", "services", "tenant", "backend"],
  routes: [{ path: "", element: <Apps /> }],
});
