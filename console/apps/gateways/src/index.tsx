import { lazy } from "react";
import { Router } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { gatewaysMessages } from "./messages";

const GatewaysOverview = lazy(() => import("./GatewaysOverview").then((m) => ({ default: m.GatewaysOverview })));
const GatewayDetail = lazy(() => import("./detail/GatewayDetail").then((m) => ({ default: m.GatewayDetail })));

export const app = defineApp({
  id: "gateways",
  messages: gatewaysMessages,
  category: "acquisition",
  layer: "acquisition",
  version: "2.1.0",
  permissions: ["device.stations.getStatus", "device.status.read", "registry.gateways.update", "registry.network.read"],
  icon: Router,
  keywords: ["gateway", "scream", "acquisition", "mapping", "pemetaan", "seedlink", "backlog", "recovery", "coverage", "akuisisi"],
  density: "compact",
  routes: [
    { path: "", element: <GatewaysOverview /> },
    { path: ":id", element: <GatewayDetail /> },
  ],
  navigation: [{ text: "navGateways", path: "" }],
});
