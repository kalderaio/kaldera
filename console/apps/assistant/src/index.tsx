import { lazy } from "react";
import { Sparkles } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { registerAppToken } from "@openkaldera/sdk";
import { assistantMessages } from "./messages";

// The service accepts only the person's token exchanged for this app.
registerAppToken("/api/assistant/", "assistant");

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const ConversationsPage = named(() => import("./ConversationsPage"), "ConversationsPage");
const UsagePage = named(() => import("./UsagePage"), "UsagePage");
const SettingsPage = named(() => import("./SettingsPage"), "SettingsPage");
const AssistantPanel = lazy(() => import("./Panel").then((m) => ({ default: m.AssistantPanel })));

/**
 * The AI assistant. Its permissions are what delegated tokens for it may ever do: the assistant's own, the reads
 * behind contracts/assistant/tools.yaml and the draft-create routes; contractgen keeps them in step.
 */
export const app = defineApp({
  id: "assistant",
  messages: assistantMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "assistant.chat.use", "assistant.drafts.create", "assistant.usage.read", "assistant.settings.read", "assistant.settings.update",
    "alarms.alarms.read", "asl.sources.read", "aviation.notices.list", "aviation.observations.list", "broadcast.messages.list",
    "broadcast.templates.list", "classifier.measures.read", "dataapi.observations.read", "dataapi.segments.read", "deformation.solutions.read",
    "device.status.read", "events.alerts.read", "events.assessments.read", "events.catalogues.get", "events.catalogues.list",
    "events.eventTypes.list", "events.events.get", "fdsnws.streams.read", "forecast.data.read", "gas.data.read",
    "health.platform.read", "infrasound.arrays.read", "lahar.status.read", "obslog.log.read", "obslog.reports.read",
    "qc.reports.read", "qc.stations.read", "qc.streams.read", "registry.network.read", "similarity.families.read",
    "thermal.data.read",
    "registry.network.readPreciseLocation",
    "aviation.notices.create", "broadcast.messages.create", "events.assessments.write", "obslog.reports.write",
  ],
  icon: Sparkles,
  keywords: ["assistant", "ai", "ask", "chat", "question", "summary", "asisten", "tanya", "ringkasan"],
  density: "compact",
  routes: [
    { path: "", element: <ConversationsPage /> },
    { path: "c/:id", element: <ConversationsPage />, title: "conversationsTitle" },
    { path: "usage", element: <UsagePage /> },
    { path: "settings", element: <SettingsPage />, density: "comfortable", contentWidth: "form" },
  ],
  assistantPanel: AssistantPanel,
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpContextTitle", body: "helpContextBody" },
      { title: "helpSourcesTitle", body: "helpSourcesBody" },
    ],
    shortcuts: [
      { keys: ["⌘", "I"], action: "scToggle" },
      { keys: ["Enter"], action: "scSend" },
      { keys: ["Shift", "Enter"], action: "scNewline" },
      { keys: ["Esc"], action: "scClose" },
    ],
  },
  navigation: [
    { text: "navConversations", path: "", end: true },
    { text: "navUsage", path: "usage" },
    { text: "navSettings", path: "settings" },
  ],
});
