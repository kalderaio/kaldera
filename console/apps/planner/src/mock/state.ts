import { mockStore } from "@openkaldera/sdk";
import type { Notification, Person, Plan, SavedView, Schedule, Task } from "../api/schemas";
import { seedState } from "./seed";

/** A stored plan or schedule: progress, next due and state are computed when served. */
export type StoredPlan = Omit<Plan, "progress">;
export type StoredSchedule = Omit<Schedule, "next_due" | "state">;
export type StoredNotification = Notification & { to: string };

export type PlannerState = {
  people: Person[];
  tasks: Task[];
  plans: StoredPlan[];
  schedules: StoredSchedule[];
  views: (SavedView & { owner: string })[];
  notifications: StoredNotification[];
};

export const plannerStore = mockStore<PlannerState>("planner.v2", () => seedState(Date.now()));
