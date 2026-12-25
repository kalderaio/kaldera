import { resourceName, type MockApi } from "@openkaldera/sdk";
import type { FeedEntry, PlanDoc, TaskTemplate } from "../api/schemas";
import { notFound, nowIso } from "./common";
import { plannerStore } from "./state";

/** Read-only fixtures for the plan pages, task templates and the activity feed. */
const DOCS: PlanDoc[] = [
  {
    name: resourceName("plan_doc", "plan-gnss-summit", "doc-brief") ?? "", id: "doc-brief", plan_id: "plan-gnss-summit", title: "Field briefing", pinned: true, version: 2,
    body: "## Daily routine\n1. Leave the western post at **05:00**.\n2. Radio check-in every two hours.\n\n| Role | Who |\n|---|---|\n| Lead | Demo Admin |",
    revisions: [{ version: 1, at: "2026-11-20T09:00:00Z", by: "admin@kaldera.local", title: "Field briefing", body: "Draft" }],
    created_at: "2026-11-20T09:00:00Z", created_by: "admin@kaldera.local", updated_at: "2026-11-22T09:00:00Z", updated_by: "admin@kaldera.local",
  },
];

const TEMPLATES: TaskTemplate[] = [
  {
    name: resourceName("task_template", "tt-battery") ?? "", id: "tt-battery", title: "Replace a station battery", kind: "repair", priority: "high", description: "Swap the battery bank.",
    checklist: ["Isolate the panel", "Swap the battery"], estimate_hours: 3, recurrence: null, created_at: "2026-11-01T09:00:00Z", created_by: "admin@kaldera.local",
  },
];

export function registerExtras(api: MockApi) {
  api.get("/plans/{plan}/docs", ({ params }) => ({ docs: DOCS.filter((d) => d.plan_id === params.plan).map((d) => ({ ...d, revisions: [] })) }));
  api.get("/plans/{plan}/docs/{id}", ({ params }) => DOCS.find((d) => d.plan_id === params.plan && d.id === params.id) ?? notFound("page"));
  api.get("/task-templates", () => ({ task_templates: TEMPLATES }));
  api.get("/activity", () => {
    const activity: FeedEntry[] = plannerStore
      .get()
      .tasks.slice(0, 12)
      .map((t, i) => ({ id: `f-${i}`, at: t.updated_at || nowIso(), by: t.created_by, kind: i % 3 ? "status" : "created", object_type: "task", object_id: t.id, plan_id: t.plan_id, title: t.title, from: "todo", to: t.status }));
    return { activity, next: "" };
  });
}
