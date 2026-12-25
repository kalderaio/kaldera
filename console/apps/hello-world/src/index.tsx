import { lazy } from "react";
import { Sparkles } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { helloWorldMessages } from "./messages";

const HelloAbout = lazy(() => import("./HelloPages").then((m) => ({ default: m.HelloAbout })));
const HelloHome = lazy(() => import("./HelloPages").then((m) => ({ default: m.HelloHome })));

/** The template app. Copy the folder, change the id, name and layer, and replace the pages. */
export const app = defineApp({
  id: "hello-world",
  messages: helloWorldMessages,
  category: "applications",
  layer: "applications",
  version: "1.0.0",
  permissions: ["device.stations.getStatus", "device.status.read"],
  icon: Sparkles,
  keywords: ["template", "example", "developer"],
  routes: [
    { path: "", element: <HelloHome /> },
    { path: "about", element: <HelloAbout /> },
  ],
  navigation: [
    { text: "navHome", path: "" },
    { text: "navAbout", path: "about" },
  ],
});
