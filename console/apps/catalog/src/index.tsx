import { lazy } from "react";
import { Blocks } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { catalogMessages } from "./messages";

const CatalogPage = lazy(() => import("./CatalogPage").then((m) => ({ default: m.CatalogPage })));

export const app = defineApp({
  id: "catalog",
  messages: catalogMessages,
  category: "platform",
  layer: "platform",
  version: "1.0.0",
  permissions: [],
  icon: Blocks,
  keywords: ["install", "apps", "marketplace", "extensions", "developer"],
  routes: [{ path: "", element: <CatalogPage /> }],
});
