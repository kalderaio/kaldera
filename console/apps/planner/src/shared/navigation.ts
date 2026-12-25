/** The pages the command palette offers, in the sidebar's order. */
export const PALETTE_PAGES = [
  { text: "navToday", path: "" },
  { text: "navInbox", path: "inbox" },
  { text: "navList", path: "tasks" },
  { text: "navBoard", path: "tasks/board" },
  { text: "navCalendar", path: "tasks/calendar" },
  { text: "navTimeline", path: "tasks/timeline" },
  { text: "navPlans", path: "plans" },
  { text: "navRoadmap", path: "plans/roadmap" },
  { text: "navMaintenance", path: "maintenance" },
  { text: "navTeam", path: "team" },
  { text: "navReports", path: "reports" },
  { text: "navActivity", path: "activity" },
  { text: "navTemplates", path: "templates" },
] as const;
