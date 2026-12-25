export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_KINDS = ["task", "field_survey", "maintenance", "inspection", "installation", "repair", "data_processing", "admin"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PLAN_KINDS = ["gnss", "edm", "gas_sampling", "geology_mapping", "deformation", "gravity", "thermal", "other"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

export const PLAN_STATUSES = ["draft", "proposed", "approved", "in_progress", "done", "cancelled"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Plan actions, each a POST /v1/plans/{id}/{action}. */
export const PLAN_ACTIONS = ["submit", "approve", "reject", "start", "complete", "cancel", "reopen"] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export const TEAM_ROLES = ["lead", "surveyor", "technician", "driver", "safety", "analyst"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const RISK_STATUSES = ["open", "mitigated", "closed"] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];

export const ABSENCE_KINDS = ["leave", "field", "training", "sick"] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];

export const INTERVAL_UNITS = ["day", "week", "month"] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

/** The registry's kinds of maintenance work, which a visit is recorded under. */
export const WORK_TYPES = ["inspection", "repair", "replacement", "calibration", "cleaning", "renovation", "installation", "other"] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const MAINTENANCE_STATES = ["overdue", "due_soon", "ok", "never"] as const;
export type MaintenanceState = (typeof MAINTENANCE_STATES)[number];

/** Days before the due date when a schedule counts as due soon. */
export const DUE_SOON_DAYS = 14;

/** Which plan actions each status allows, the workflow the service enforces. */
export const PLAN_FLOW: Record<PlanStatus, PlanAction[]> = {
  draft: ["submit", "cancel"],
  proposed: ["approve", "reject", "cancel"],
  approved: ["start", "cancel"],
  in_progress: ["complete", "cancel"],
  done: [],
  cancelled: ["reopen"],
};

export const PLAN_ACTION_TARGET: Record<PlanAction, PlanStatus> = {
  submit: "proposed",
  approve: "approved",
  reject: "draft",
  start: "in_progress",
  complete: "done",
  cancel: "cancelled",
  reopen: "draft",
};

/** Plans whose content may still change freely; later edits keep the approved baseline. */
export const isPlanEditable = (s: PlanStatus) => s !== "done" && s !== "cancelled";
