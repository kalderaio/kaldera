import { z } from "zod";
import { ABSENCE_KINDS, INTERVAL_UNITS, MAINTENANCE_STATES, PLAN_KINDS, PLAN_STATUSES, PRIORITIES, RISK_STATUSES, TASK_KINDS, TASK_STATUSES, TEAM_ROLES, WORK_TYPES } from "../model/domain";

const str = () => z.string().nullish().transform((v) => v ?? "");
const num = () => z.number().nullish().transform((v) => v ?? 0);
const day = () => z.string().nullish().transform((v) => v || null);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => (v ?? []) as z.infer<T>[]);

export const absenceSchema = z.object({ id: z.string(), kind: z.enum(ABSENCE_KINDS), from: z.string(), to: z.string(), note: str() });
export type Absence = z.infer<typeof absenceSchema>;

export const personSchema = z.object({
  name: str(),
  email: z.string(),
  display_name: z.string(),
  team: str(),
  title: str(),
  /** Hours a week the person can give to planned work. */
  capacity_hours: z.number().nullish().transform((v) => v ?? 40),
  absences: list(absenceSchema),
});
export type Person = z.infer<typeof personSchema>;

export const checklistItemSchema = z.object({ id: z.string(), text: z.string(), done: z.boolean() });
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const linkSchema = z.object({ id: z.string(), title: z.string(), url: z.string() });
export type TaskLink = z.infer<typeof linkSchema>;

export const commentSchema = z.object({ id: z.string(), by: z.string(), at: z.string(), body: z.string(), mentions: list(z.string()) });
export type Comment = z.infer<typeof commentSchema>;

export const activitySchema = z.object({ id: z.string(), at: z.string(), by: z.string(), kind: z.string(), from: str(), to: str() });
export type Activity = z.infer<typeof activitySchema>;

export const timeEntrySchema = z.object({ id: z.string(), by: z.string(), at: z.string(), day: z.string(), hours: z.number(), note: str() });
export type TimeEntry = z.infer<typeof timeEntrySchema>;

export const recurrenceSchema = z.object({ every: z.number(), unit: z.enum(INTERVAL_UNITS) });
export type Recurrence = z.infer<typeof recurrenceSchema>;

export const taskSchema = z.object({
  name: str(),
  id: z.string(),
  title: z.string(),
  description: str(),
  kind: z.enum(TASK_KINDS),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(PRIORITIES),
  assignees: list(z.string()),
  watchers: list(z.string()),
  start: day(),
  due: day(),
  stations: list(z.string()),
  /** Registry places that are not stations, such as an observation post. */
  sites: list(z.string()),
  /** Registry assets and instruments. */
  assets: list(z.string()),
  plan_id: str(),
  schedule_id: str(),
  parent_id: str(),
  depends_on: list(z.string()),
  milestone: z.boolean().nullish().transform((v) => v ?? false),
  estimate_hours: num(),
  logged_hours: num(),
  time_entries: list(timeEntrySchema),
  checklist: list(checklistItemSchema),
  links: list(linkSchema),
  comments: list(commentSchema),
  activity: list(activitySchema),
  recurrence: recurrenceSchema.nullish().transform((v) => v ?? null),
  blocked_reason: str(),
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
  completed_at: day(),
});
export type Task = z.infer<typeof taskSchema>;

export const teamMemberSchema = z.object({ email: z.string(), role: z.enum(TEAM_ROLES) });
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const equipmentSchema = z.object({ id: z.string(), item: z.string(), quantity: z.number(), packed: z.boolean() });
export type Equipment = z.infer<typeof equipmentSchema>;

export const riskSchema = z.object({
  id: z.string(),
  title: z.string(),
  likelihood: z.number().int().min(1).max(5),
  impact: z.number().int().min(1).max(5),
  mitigation: str(),
  owner: str(),
  status: z.enum(RISK_STATUSES),
});
export type Risk = z.infer<typeof riskSchema>;

export const reviewSchema = z.object({ id: z.string(), at: z.string(), by: z.string(), action: z.string(), from: z.string(), to: z.string(), comment: str() });
export type Review = z.infer<typeof reviewSchema>;

export const planProgressSchema = z.object({
  tasks: num(),
  done: num(),
  overdue: num(),
  estimate_hours: num(),
  logged_hours: num(),
});

export const planSchema = z.object({
  name: str(),
  id: z.string(),
  title: z.string(),
  kind: z.enum(PLAN_KINDS),
  status: z.enum(PLAN_STATUSES),
  objectives: str(),
  start: z.string(),
  end: z.string(),
  baseline_start: day(),
  baseline_end: day(),
  team: list(teamMemberSchema),
  stations: list(z.string()),
  equipment: list(equipmentSchema),
  logistics: str(),
  risks: list(riskSchema),
  reviews: list(reviewSchema),
  approved_by: str(),
  approved_at: day(),
  template_id: str(),
  progress: planProgressSchema.nullish().transform((v) => v ?? { tasks: 0, done: 0, overdue: 0, estimate_hours: 0, logged_hours: 0 }),
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
});
export type Plan = z.infer<typeof planSchema>;

export const checklistResultSchema = z.object({ text: z.string(), ok: z.boolean() });
export const maintenanceLogSchema = z.object({
  id: z.string(),
  day: z.string(),
  by: z.string(),
  at: z.string(),
  notes: str(),
  /** The due date the work answered; on time when day ≤ due. */
  due: day(),
  on_time: z.boolean(),
  results: list(checklistResultSchema),
  task_id: str(),
  /** What became of the visit's entry in the registry's maintenance record. */
  registry_status: z.enum(["recorded", "skipped", "forbidden", "unavailable", "failed", "pending"]).nullish().transform((v) => v ?? "skipped"),
  registry_event_id: str(),
});
export type MaintenanceLog = z.infer<typeof maintenanceLogSchema>;

export const scheduleSchema = z.object({
  name: str(),
  id: z.string(),
  station: str(),
  site_id: str(),
  asset_id: str(),
  title: z.string(),
  description: str(),
  every: z.number(),
  unit: z.enum(INTERVAL_UNITS),
  checklist: list(z.string()),
  default_assignee: str(),
  estimate_hours: num(),
  auto_open_days: num(),
  work_type: z.enum(WORK_TYPES).nullish().transform((v) => v ?? "inspection"),
  last_done: day(),
  next_due: day(),
  state: z.enum(MAINTENANCE_STATES),
  open_task_id: str(),
  log: list(maintenanceLogSchema),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Schedule = z.infer<typeof scheduleSchema>;

export const templateTaskSchema = z.object({ key: z.string(), title: z.string(), kind: z.enum(TASK_KINDS), offset_days: z.number(), duration_days: z.number(), estimate_hours: num(), milestone: z.boolean().nullish().transform((v) => v ?? false), depends_on: list(z.string()) });
export const templateSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(PLAN_KINDS),
  description: str(),
  duration_days: z.number(),
  tasks: list(templateTaskSchema),
  equipment: list(z.string()),
  risks: list(z.string()),
});
export type PlanTemplate = z.infer<typeof templateSchema>;

export const viewSchema = z.object({ id: z.string(), title: z.string(), query: z.string(), owner: str(), shared: z.boolean().nullish().transform((v) => v ?? false), created_at: z.string() });
export type SavedView = z.infer<typeof viewSchema>;

export const notificationSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.string(),
  by: str(),
  task_id: str(),
  plan_id: str(),
  doc_id: str(),
  title: z.string(),
  read: z.boolean(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const tasksResponse = z.object({ tasks: list(taskSchema) });
export const plansResponse = z.object({ plans: list(planSchema) });
export const schedulesResponse = z.object({ schedules: list(scheduleSchema) });
export const peopleResponse = z.object({ people: list(personSchema) });
export const templatesResponse = z.object({ templates: list(templateSchema) });
export const viewsResponse = z.object({ views: list(viewSchema) });
export const notificationsResponse = z.object({ notifications: list(notificationSchema), unread: num() });
export const bulkResponse = z.object({ tasks: list(taskSchema) });

export const docRevisionSchema = z.object({ version: z.number(), at: z.string(), by: str(), title: z.string(), body: str() });
export type DocRevision = z.infer<typeof docRevisionSchema>;

/** A page of a plan, in Markdown. */
export const docSchema = z.object({
  name: str(),
  id: z.string(),
  plan_id: z.string(),
  title: z.string(),
  body: str(),
  version: z.number(),
  pinned: z.boolean().nullish().transform((v) => v ?? false),
  revisions: list(docRevisionSchema),
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
  updated_by: str(),
});
export type PlanDoc = z.infer<typeof docSchema>;

export const taskTemplateSchema = z.object({
  name: str(),
  id: z.string(),
  title: z.string(),
  kind: z.enum(TASK_KINDS),
  priority: z.enum(PRIORITIES),
  description: str(),
  checklist: list(z.string()),
  estimate_hours: num(),
  recurrence: recurrenceSchema.nullish().transform((v) => v ?? null),
  created_at: z.string(),
  created_by: str(),
});
export type TaskTemplate = z.infer<typeof taskTemplateSchema>;

export const feedEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  by: str(),
  kind: z.string(),
  object_type: z.enum(["task", "plan", "schedule", "doc"]),
  object_id: z.string(),
  plan_id: str(),
  title: str(),
  from: str(),
  to: str(),
});
export type FeedEntry = z.infer<typeof feedEntrySchema>;

export const docsResponse = z.object({ docs: list(docSchema) });
export const taskTemplatesResponse = z.object({ task_templates: list(taskTemplateSchema) });
export const activityResponse = z.object({ activity: list(feedEntrySchema), next: str() });
