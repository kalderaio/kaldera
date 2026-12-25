import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import type { PlanAction } from "../model/domain";
import {
  activityResponse, bulkResponse, docSchema, docsResponse, notificationsResponse, peopleResponse, personSchema, planSchema, plansResponse, scheduleSchema, schedulesResponse, taskSchema, tasksResponse,
  taskTemplateSchema, taskTemplatesResponse, templatesResponse, viewSchema, viewsResponse,
  type Absence, type Task,
} from "./schemas";

export const PLANNER_API = "/api/planner/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export const plannerKeys = {
  all: ["planner"] as const,
  tasks: ["planner", "tasks"] as const,
  task: (id: string) => ["planner", "tasks", id] as const,
  plans: ["planner", "plans"] as const,
  plan: (id: string) => ["planner", "plans", id] as const,
  templates: ["planner", "templates"] as const,
  schedules: ["planner", "maintenance"] as const,
  schedule: (id: string) => ["planner", "maintenance", id] as const,
  people: ["planner", "people"] as const,
  views: ["planner", "views"] as const,
  notifications: ["planner", "notifications"] as const,
  docs: (plan: string) => ["planner", "plans", plan, "docs"] as const,
  doc: (plan: string, id: string) => ["planner", "plans", plan, "docs", id] as const,
  taskTemplates: ["planner", "task-templates"] as const,
  activity: (plan?: string) => ["planner", "activity", plan ?? ""] as const,
};

export const useTasks = () => useQuery({ queryKey: plannerKeys.tasks, queryFn: () => apiFetch(`${PLANNER_API}/tasks`, tasksResponse).then((r) => r.tasks) });
/** One task, shown at once from the list when that is loaded, then as the service has it now. */
export function useTask(id: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: plannerKeys.task(id),
    queryFn: () => apiFetch(`${PLANNER_API}/tasks/${enc(id)}`, taskSchema),
    enabled: !!id,
    placeholderData: () => qc.getQueryData<Task[]>(plannerKeys.tasks)?.find((t) => t.id === id),
  });
}
export const usePlans = () => useQuery({ queryKey: plannerKeys.plans, queryFn: () => apiFetch(`${PLANNER_API}/plans`, plansResponse).then((r) => r.plans) });
export const usePlan = (id: string) => useQuery({ queryKey: plannerKeys.plan(id), queryFn: () => apiFetch(`${PLANNER_API}/plans/${enc(id)}`, planSchema), enabled: !!id });
export const useTemplates = () => useQuery({ queryKey: plannerKeys.templates, queryFn: () => apiFetch(`${PLANNER_API}/templates`, templatesResponse).then((r) => r.templates), staleTime: Infinity });
export const useSchedules = () => useQuery({ queryKey: plannerKeys.schedules, queryFn: () => apiFetch(`${PLANNER_API}/maintenance`, schedulesResponse).then((r) => r.schedules) });
export const useSchedule = (id: string) => useQuery({ queryKey: plannerKeys.schedule(id), queryFn: () => apiFetch(`${PLANNER_API}/maintenance/${enc(id)}`, scheduleSchema), enabled: !!id });
export const usePeopleQuery = () => useQuery({ queryKey: plannerKeys.people, queryFn: () => apiFetch(`${PLANNER_API}/people`, peopleResponse).then((r) => r.people), staleTime: 60_000 });
export const useViews = () => useQuery({ queryKey: plannerKeys.views, queryFn: () => apiFetch(`${PLANNER_API}/views`, viewsResponse).then((r) => r.views) });
export const useNotifications = () =>
  useQuery({ queryKey: plannerKeys.notifications, queryFn: () => apiFetch(`${PLANNER_API}/notifications`, notificationsResponse), refetchInterval: 60_000 });

/** A mutation that refreshes everything the planner shows when it succeeds: tasks, plans and schedules all derive from each other. */
function usePlannerMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: plannerKeys.all }) });
}

export type TaskInput = Partial<Omit<Task, "checklist" | "links">> & { checklist?: { id?: string; text: string; done: boolean }[]; links?: { id?: string; title: string; url: string }[]; template_id?: string };

export const useCreateTask = () => usePlannerMutation((body: TaskInput) => apiFetch(`${PLANNER_API}/tasks`, taskSchema, send("POST", body)));

/** Changes a task, showing the change at once (a card moves on the board before the service answers). */
export function usePatchTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TaskInput }) => apiFetch(`${PLANNER_API}/tasks/${enc(id)}`, taskSchema, send("PATCH", patch)),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: plannerKeys.tasks, exact: true });
      await qc.cancelQueries({ queryKey: plannerKeys.task(id), exact: true });
      const before = qc.getQueryData<Task[]>(plannerKeys.tasks);
      const one = qc.getQueryData<Task>(plannerKeys.task(id));
      if (before) qc.setQueryData<Task[]>(plannerKeys.tasks, before.map((t) => (t.id === id ? ({ ...t, ...patch } as Task) : t)));
      if (one) qc.setQueryData<Task>(plannerKeys.task(id), { ...one, ...patch } as Task);
      return { before, one };
    },
    onError: (_e, { id }, ctx) => {
      if (ctx?.before) qc.setQueryData(plannerKeys.tasks, ctx.before);
      if (ctx?.one) qc.setQueryData(plannerKeys.task(id), ctx.one);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: plannerKeys.all }),
  });
}

export type BulkPatch = Partial<Pick<Task, "status" | "priority" | "assignees" | "due" | "kind">>;
export const useBulkTasks = () => usePlannerMutation(({ ids, patch }: { ids: string[]; patch: BulkPatch }) => apiFetch(`${PLANNER_API}/tasks/bulk`, bulkResponse, send("POST", { ids, patch })));
export const useComment = () => usePlannerMutation(({ id, body }: { id: string; body: string }) => apiFetch(`${PLANNER_API}/tasks/${enc(id)}/comments`, taskSchema, send("POST", { body })));
export const useLogTime = () =>
  usePlannerMutation(({ id, ...body }: { id: string; hours: number; day: string; note: string }) => apiFetch(`${PLANNER_API}/tasks/${enc(id)}/time`, taskSchema, send("POST", body)));
export const useDeleteTask = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/tasks/${enc(id)}`, z.unknown(), send("DELETE")));

export type PlanInput = Record<string, unknown>;
export const useCreatePlan = () => usePlannerMutation((body: PlanInput) => apiFetch(`${PLANNER_API}/plans`, planSchema, send("POST", body)));
export const usePatchPlan = () => usePlannerMutation(({ id, patch }: { id: string; patch: PlanInput }) => apiFetch(`${PLANNER_API}/plans/${enc(id)}`, planSchema, send("PATCH", patch)));
export const usePlanAction = () =>
  usePlannerMutation(({ id, action, comment, force }: { id: string; action: PlanAction; comment?: string; force?: boolean }) =>
    apiFetch(`${PLANNER_API}/plans/${enc(id)}/${action}`, planSchema, send("POST", { comment, force })),
  );
export const useDeletePlan = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/plans/${enc(id)}`, z.unknown(), send("DELETE")));

export const useCreateSchedule = () => usePlannerMutation((body: Record<string, unknown>) => apiFetch(`${PLANNER_API}/maintenance`, scheduleSchema, send("POST", body)));
export const usePatchSchedule = () =>
  usePlannerMutation(({ id, patch }: { id: string; patch: Record<string, unknown> }) => apiFetch(`${PLANNER_API}/maintenance/${enc(id)}`, scheduleSchema, send("PATCH", patch)));
export const useDeleteSchedule = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/maintenance/${enc(id)}`, z.unknown(), send("DELETE")));
export const useMarkDone = () =>
  usePlannerMutation(({ id, ...body }: { id: string; day: string; notes: string; results: { text: string; ok: boolean }[]; record_in_registry?: boolean }) =>
    apiFetch(`${PLANNER_API}/maintenance/${enc(id)}/done`, scheduleSchema, send("POST", body)),
  );
export const useScheduleTask = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/maintenance/${enc(id)}/task`, taskSchema, send("POST")));

export const useAddAbsence = () =>
  usePlannerMutation(({ email, ...body }: Omit<Absence, "id"> & { email: string }) => apiFetch(`${PLANNER_API}/people/${enc(email)}/absences`, personSchema, send("POST", body)));
export const usePatchPerson = () =>
  usePlannerMutation(({ email, ...body }: { email: string; display_name?: string; team?: string; title?: string; capacity_hours?: number }) =>
    apiFetch(`${PLANNER_API}/people/${enc(email)}`, personSchema, send("PATCH", body)),
  );
export const useDeleteAbsence = () =>
  usePlannerMutation(({ email, id }: { email: string; id: string }) => apiFetch(`${PLANNER_API}/people/${enc(email)}/absences/${enc(id)}`, z.unknown(), send("DELETE")));

export const useSaveView = () => usePlannerMutation((body: { title: string; query: string; shared?: boolean }) => apiFetch(`${PLANNER_API}/views`, viewSchema, send("POST", body)));
export const useDeleteView = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/views/${enc(id)}`, z.unknown(), send("DELETE")));
export const useMarkRead = () => usePlannerMutation((ids?: string[]) => apiFetch(`${PLANNER_API}/notifications/read`, z.unknown(), send("POST", ids ? { ids } : {})));

export const useDocs = (plan: string) =>
  useQuery({ queryKey: plannerKeys.docs(plan), queryFn: () => apiFetch(`${PLANNER_API}/plans/${enc(plan)}/docs`, docsResponse).then((r) => r.docs), enabled: !!plan });
export const useDoc = (plan: string, id: string) =>
  useQuery({ queryKey: plannerKeys.doc(plan, id), queryFn: () => apiFetch(`${PLANNER_API}/plans/${enc(plan)}/docs/${enc(id)}`, docSchema), enabled: !!plan && !!id });
export type DocInput = { title?: string; body?: string; pinned?: boolean; version?: number };
export const useCreateDoc = () => usePlannerMutation(({ plan, ...body }: DocInput & { plan: string }) => apiFetch(`${PLANNER_API}/plans/${enc(plan)}/docs`, docSchema, send("POST", body)));
export const usePatchDoc = () =>
  usePlannerMutation(({ plan, id, ...body }: DocInput & { plan: string; id: string }) => apiFetch(`${PLANNER_API}/plans/${enc(plan)}/docs/${enc(id)}`, docSchema, send("PATCH", body)));
export const useDeleteDoc = () => usePlannerMutation(({ plan, id }: { plan: string; id: string }) => apiFetch(`${PLANNER_API}/plans/${enc(plan)}/docs/${enc(id)}`, z.unknown(), send("DELETE")));

export const useTaskTemplates = () =>
  useQuery({ queryKey: plannerKeys.taskTemplates, queryFn: () => apiFetch(`${PLANNER_API}/task-templates`, taskTemplatesResponse).then((r) => r.task_templates), staleTime: 60_000 });
export type TaskTemplateInput = { title: string; kind?: string; priority?: string; description?: string; checklist?: string[]; estimate_hours?: number; recurrence?: { every: number; unit: string } | null };
export const useCreateTaskTemplate = () => usePlannerMutation((body: TaskTemplateInput) => apiFetch(`${PLANNER_API}/task-templates`, taskTemplateSchema, send("POST", body)));
export const useDeleteTaskTemplate = () => usePlannerMutation((id: string) => apiFetch(`${PLANNER_API}/task-templates/${enc(id)}`, z.unknown(), send("DELETE")));

/** The activity feed, newest first; plan narrows it to one plan. */
export const useActivity = (plan?: string, limit = 100) =>
  useQuery({
    queryKey: plannerKeys.activity(plan),
    queryFn: () => apiFetch(`${PLANNER_API}/activity?limit=${limit}${plan ? `&plan=${enc(plan)}` : ""}`, activityResponse),
    refetchInterval: 60_000,
  });
