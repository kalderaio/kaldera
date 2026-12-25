import { lazy } from "react";
import { LineChart } from "lucide-react";
import { defineApp } from "@kalderaio/app-sdk";
import { dataMessages } from "./messages";

const DataExplorer = lazy(() => import("./explorer/DataExplorer").then((m) => ({ default: m.DataExplorer })));

export const app = defineApp({
  id: "data",
  messages: dataMessages,
  category: "streams",
  layer: "streams",
  version: "1.0.0",
  permissions: ["dataapi.observations.read", "device.stations.getStatus", "device.status.read"],
  icon: LineChart,
  keywords: ["observations", "telemetry", "query", "plot", "gaps"],
  routes: [{ path: "", element: <DataExplorer /> }],
});
