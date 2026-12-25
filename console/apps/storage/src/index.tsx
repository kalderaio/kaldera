import { lazy } from "react";
import { HardDrive } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { storageMessages } from "./messages";

const Storage = lazy(() => import("./Storage").then((m) => ({ default: m.Storage })));

/** Where the platform keeps its data: size, growth per day and room left. Read from the health service. */
export const app = defineApp({
  id: "storage",
  messages: storageMessages,
  category: "data-services",
  layer: "data-services",
  version: "1.0.0",
  permissions: ["health.platform.read"],
  icon: HardDrive,
  keywords: ["disk", "capacity", "size", "growth", "clickhouse", "archive", "postgres", "s3", "retention"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpGrowthTitle", body: "helpGrowthBody" },
      { title: "helpFullTitle", body: "helpFullBody" },
      { title: "helpNotMeasuredTitle", body: "helpNotMeasuredBody" },
    ],
  },
  routes: [{ path: "", element: <Storage /> }],
});
