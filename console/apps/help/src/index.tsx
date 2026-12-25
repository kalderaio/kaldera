import { lazy } from "react";
import { LifeBuoy } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { helpMessages } from "./messages";

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const HomePage = page(() => import("./home/HomePage"), "HomePage");
const GuidesPage = page(() => import("./guides/GuidesPage"), "GuidesPage");
const GuidePage = page(() => import("./guides/GuidePage"), "GuidePage");
const EventReferencePage = page(() => import("./events/EventReferencePage"), "EventReferencePage");
const EventTypePage = page(() => import("./events/EventTypePage"), "EventTypePage");
const RunbooksPage = page(() => import("./runbooks/RunbooksPage"), "RunbooksPage");
const RunbookPage = page(() => import("./runbooks/RunbookPage"), "RunbookPage");
const ShortcutsPage = page(() => import("./shortcuts/ShortcutsPage"), "ShortcutsPage");
const GlossaryPage = page(() => import("./glossary/GlossaryPage"), "GlossaryPage");

/** The help centre, with one search over all of it. The top bar's help panel links here. */
export const app = defineApp({
  id: "help",
  messages: helpMessages,
  category: "platform",
  layer: "platform",
  version: "1.0.0",
  permissions: ["events.eventTypes.list"],
  icon: LifeBuoy,
  keywords: ["help", "guide", "runbook", "manual", "glossary", "shortcuts", "reference", "event types", "bantuan", "panduan", "glosarium", "pintasan", "referensi", "VTA", "VTB", "MP", "guguran", "awan panas", "hembusan", "tremor"],
  routes: [
    { path: "", element: <HomePage /> },
    { path: "guides", element: <GuidesPage /> },
    { path: "guides/:id", element: <GuidePage /> },
    { path: "events", element: <EventReferencePage /> },
    { path: "events/:code", element: <EventTypePage /> },
    { path: "runbooks", element: <RunbooksPage /> },
    { path: "runbooks/:id", element: <RunbookPage /> },
    { path: "shortcuts", element: <ShortcutsPage /> },
    { path: "glossary", element: <GlossaryPage /> },
  ],
  navigation: [
    { text: "navHome", path: "", end: true },
    { text: "navGuides", path: "guides" },
    { text: "navEvents", path: "events" },
    { text: "navRunbooks", path: "runbooks" },
    { text: "navShortcuts", path: "shortcuts" },
    { text: "navGlossary", path: "glossary" },
  ],
});
