import { lazy } from "react";
import { ScrollText } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { logsMessages } from "./messages";

const LogsPage = lazy(() => import("./LogsPage").then((m) => ({ default: m.LogsPage })));

export const app = defineApp({
  id: "logs",
  messages: logsMessages,
  category: "platform",
  layer: "platform",
  version: "1.0.0",
  permissions: ["logs.lines.read"],
  icon: ScrollText,
  keywords: ["log", "logs", "loki", "error", "warning", "request", "debug", "trace", "galat", "peringatan", "catatan"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLevelsTitle", body: "helpLevelsBody" },
      { title: "helpRequestTitle", body: "helpRequestBody" },
      { title: "helpFollowTitle", body: "helpFollowBody" },
    ],
    shortcuts: [
      { keys: ["/"], action: "shortcutSearch", group: "shortcutsGroup" },
      { keys: ["J"], action: "shortcutNext", group: "shortcutsGroup" },
      { keys: ["K"], action: "shortcutPrev", group: "shortcutsGroup" },
      { keys: ["Enter"], action: "shortcutOpen", group: "shortcutsGroup" },
      { keys: ["Esc"], action: "shortcutClose", group: "shortcutsGroup" },
    ],
  },
  contentWidth: "full",
  density: "compact",
  routes: [{ path: "", element: <LogsPage />, layout: "workspace" }],
});
