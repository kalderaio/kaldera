import { lazy } from "react";
import { CalendarCheck } from "lucide-react";
import { defineApp } from "@kalderaio/app-sdk";
import { plannerMessages } from "./messages";

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));
const TodayPage = page(() => import("./today/TodayPage"), "TodayPage");
const ListPage = page(() => import("./tasks/ListPage"), "ListPage");
const BoardPage = page(() => import("./tasks/BoardPage"), "BoardPage");
const CalendarPage = page(() => import("./tasks/CalendarPage"), "CalendarPage");
const TimelinePage = page(() => import("./tasks/TimelinePage"), "TimelinePage");
const TaskPage = page(() => import("./tasks/detail/TaskPage"), "TaskPage");
const PlansPage = page(() => import("./plans/PlansPage"), "PlansPage");
const PlanPage = page(() => import("./plans/PlanPage"), "PlanPage");
const MaintenancePage = page(() => import("./maintenance/MaintenancePage"), "MaintenancePage");
const SchedulePage = page(() => import("./maintenance/SchedulePage"), "SchedulePage");
const TeamPage = page(() => import("./team/TeamPage"), "TeamPage");
const ReportsPage = page(() => import("./reports/ReportsPage"), "ReportsPage");
const InboxPage = page(() => import("./inbox/InboxPage"), "InboxPage");
const ActivityPage = page(() => import("./activity/ActivityPage"), "ActivityPage");
const RoadmapPage = page(() => import("./roadmap/RoadmapPage"), "RoadmapPage");
const TemplatesPage = page(() => import("./templates/TemplatesPage"), "TemplatesPage");

export const app = defineApp({
  id: "planner",
  messages: plannerMessages,
  category: "applications",
  layer: "applications",
  version: "1.0.0",
  contentWidth: "full",
  permissions: [
    "device.status.read", "registry.network.read", "registry.records.write",
    "planner.docs.update", "planner.maintenance.list", "planner.maintenance.record", "planner.maintenance.update", "planner.me.manage", "planner.people.list", "planner.people.update",
    "planner.plans.approve", "planner.plans.create", "planner.plans.list", "planner.plans.update", "planner.tasks.create", "planner.tasks.delete", "planner.tasks.list", "planner.tasks.update",
  ],
  icon: CalendarCheck,
  keywords: ["tasks", "planning", "survey", "maintenance", "schedule", "calendar", "kanban", "gantt", "roadmap", "wiki", "tugas", "rencana"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpQuickAddTitle", body: "helpQuickAddBody" },
      { title: "helpPlansTitle", body: "helpPlansBody" },
      { title: "helpMaintenanceTitle", body: "helpMaintenanceBody" },
      { title: "helpWorkloadTitle", body: "helpWorkloadBody" },
    ],
    shortcuts: [
      { keys: ["N"], action: "shortcutNew" },
      { keys: ["."], action: "shortcutPalette" },
      { keys: ["/"], action: "shortcutSearch" },
      { keys: ["Ctrl", "Enter"], action: "shortcutComment" },
    ],
  },
  routes: [
    { path: "", element: <TodayPage /> },
    { path: "tasks", element: <ListPage /> },
    { path: "tasks/board", element: <BoardPage />, title: "viewBoard", layout: "workspace" },
    { path: "tasks/calendar", element: <CalendarPage />, title: "viewCalendar", layout: "workspace" },
    { path: "tasks/timeline", element: <TimelinePage />, title: "viewTimeline", layout: "workspace" },
    { path: "tasks/:id", element: <TaskPage />, title: "taskTitle" },
    { path: "plans", element: <PlansPage /> },
    { path: "plans/:id", element: <PlanPage />, title: "planTitle" },
    { path: "maintenance", element: <MaintenancePage /> },
    { path: "maintenance/:id", element: <SchedulePage />, title: "scheduleTitle" },
    { path: "team", element: <TeamPage /> },
    { path: "reports", element: <ReportsPage /> },
    { path: "inbox", element: <InboxPage /> },
    { path: "activity", element: <ActivityPage /> },
    { path: "roadmap", element: <RoadmapPage />, layout: "workspace" },
    { path: "templates", element: <TemplatesPage /> },
  ],
  navigation: [
    { text: "navToday", path: "", end: true },
    { text: "navInbox", path: "inbox" },
    { type: "section", text: "navWork", items: [
      { text: "navList", path: "tasks", end: true },
      { text: "navBoard", path: "tasks/board" },
      { text: "navCalendar", path: "tasks/calendar" },
      { text: "navTimeline", path: "tasks/timeline" },
    ] },
    { type: "section", text: "navPlanning", items: [
      { text: "navPlans", path: "plans", end: false },
      { text: "navRoadmap", path: "roadmap" },
      { text: "navMaintenance", path: "maintenance", end: false },
    ] },
    { type: "section", text: "navTeamSection", items: [
      { text: "navTeam", path: "team" },
      { text: "navReports", path: "reports" },
      { text: "navActivity", path: "activity" },
    ] },
    { type: "section", text: "navManage", items: [{ text: "navTemplates", path: "templates" }] },
  ],
});
