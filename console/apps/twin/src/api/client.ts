import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { PLANNER_API, TWIN_API } from "./paths";
import {
  changesResponseSchema, forecastsResponseSchema, graphSchema, impactSchema, predictionSchema, predictionsResponseSchema, scenarioSchema, scenariosResponseSchema, snapshotSchema, summarySchema, timelineSchema,
  type Prediction, type Scenario,
} from "./schemas";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export const twinKeys = {
  all: ["twin"] as const,
  graph: ["twin", "graph"] as const,
  snapshot: (at: string | null) => ["twin", "snapshot", at ?? "live"] as const,
  timeline: (days: number) => ["twin", "timeline", days] as const,
  changes: (from: string, to: string, node: string) => ["twin", "changes", from, to, node] as const,
  summary: (at: string | null) => ["twin", "summary", at ?? "live"] as const,
  impact: (failed: string[], at: string | null) => ["twin", "impact", [...failed].sort().join(","), at ?? "live"] as const,
  scenarios: ["twin", "scenarios"] as const,
  forecasts: (station: string) => ["twin", "forecasts", station] as const,
  predictions: ["twin", "predictions"] as const,
};

export const useGraph = () => useQuery({ queryKey: twinKeys.graph, queryFn: () => apiFetch(`${TWIN_API}/graph`, graphSchema), staleTime: 60_000 });

/** The state at a time; null is now, refreshed while open. */
export const useSnapshot = (at: string | null) =>
  useQuery({
    queryKey: twinKeys.snapshot(at),
    queryFn: () => apiFetch(`${TWIN_API}/snapshot${at ? `?at=${enc(at)}` : ""}`, snapshotSchema),
    placeholderData: keepPreviousData,
    refetchInterval: at ? false : 30_000,
    staleTime: at ? Infinity : 0,
  });

export const stepFor = (days: number) => (days <= 7 ? 3600 : 3 * 3600);

export const useTimeline = (days: number) =>
  useQuery({
    queryKey: twinKeys.timeline(days),
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86_400_000);
      return apiFetch(`${TWIN_API}/timeline?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), step_s: String(stepFor(days)) })}`, timelineSchema);
    },
    refetchInterval: 5 * 60_000,
    placeholderData: keepPreviousData,
  });

export const useChanges = (from: string, to: string, node = "") =>
  useQuery({
    queryKey: twinKeys.changes(from, to, node),
    queryFn: () => apiFetch(`${TWIN_API}/changes?${new URLSearchParams({ from, to, ...(node ? { node } : {}) })}`, changesResponseSchema).then((r) => r.changes),
    placeholderData: keepPreviousData,
  });

export const useSummary = (at: string | null) =>
  useQuery({ queryKey: twinKeys.summary(at), queryFn: () => apiFetch(`${TWIN_API}/summary${at ? `?at=${enc(at)}` : ""}`, summarySchema), placeholderData: keepPreviousData, refetchInterval: at ? false : 30_000 });

/** What fails with the given nodes: a computation, cached per set of nodes. */
export const useImpact = (failed: string[], at: string | null = null) =>
  useQuery({
    queryKey: twinKeys.impact(failed, at),
    queryFn: () => apiFetch(`${TWIN_API}/impact`, impactSchema, send("POST", { failed, ...(at ? { at } : {}) })),
    enabled: failed.length > 0,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

export const useScenarios = (enabled = true) => useQuery({ queryKey: twinKeys.scenarios, queryFn: () => apiFetch(`${TWIN_API}/scenarios`, scenariosResponseSchema).then((r) => r.scenarios), enabled });

function useTwinMutation<V, R>(fn: (v: V) => Promise<R>, key: readonly unknown[]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: key }) });
}

export type ScenarioInput = Pick<Scenario, "title" | "description" | "failed">;
export const useCreateScenario = () => useTwinMutation((body: ScenarioInput) => apiFetch(`${TWIN_API}/scenarios`, scenarioSchema, send("POST", body)), twinKeys.scenarios);
export const usePatchScenario = () => useTwinMutation(({ id, ...body }: Partial<ScenarioInput> & { id: string }) => apiFetch(`${TWIN_API}/scenarios/${enc(id)}`, scenarioSchema, send("PATCH", body)), twinKeys.scenarios);
export const useDeleteScenario = () => useTwinMutation((id: string) => apiFetch(`${TWIN_API}/scenarios/${enc(id)}`, z.unknown(), send("DELETE")), twinKeys.scenarios);

export const useForecasts = (station = "") =>
  useQuery({ queryKey: twinKeys.forecasts(station), queryFn: () => apiFetch(`${TWIN_API}/forecasts${station ? `?station=${enc(station)}` : ""}`, forecastsResponseSchema).then((r) => r.forecasts), staleTime: 5 * 60_000 });

export const usePredictions = () => useQuery({ queryKey: twinKeys.predictions, queryFn: () => apiFetch(`${TWIN_API}/predictions`, predictionsResponseSchema).then((r) => r.predictions) });

function usePredictionMutation<V>(fn: (v: V) => Promise<Prediction>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (p) => qc.setQueryData<Prediction[]>(twinKeys.predictions, (list) => list?.map((x) => (x.id === p.id ? p : x))),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: twinKeys.predictions });
      qc.invalidateQueries({ queryKey: ["twin", "summary"] });
    },
  });
}

export const useDismissPrediction = () => usePredictionMutation(({ id, reason }: { id: string; reason: string }) => apiFetch(`${TWIN_API}/predictions/${enc(id)}/dismiss`, predictionSchema, send("POST", { reason })));
export const useRestorePrediction = () => usePredictionMutation((id: string) => apiFetch(`${TWIN_API}/predictions/${enc(id)}/restore`, predictionSchema, send("POST")));

// ---- Planner (the real service) -------------------------------------------------------------------

const str = z.string().nullish().transform((v) => v ?? "");
export const plannerTaskSchema = z.object({ id: z.string(), name: str, title: z.string(), status: z.string(), kind: z.string(), priority: str, due: z.string().nullish().transform((v) => v || null), stations: z.array(z.string()).nullish().transform((v) => v ?? []), assignees: z.array(z.string()).nullish().transform((v) => v ?? []) });
export type PlannerTask = z.infer<typeof plannerTaskSchema>;
export const plannerScheduleSchema = z.object({
  id: z.string(),
  name: str,
  station: str,
  site_id: str,
  asset_id: str,
  title: z.string(),
  every: z.number(),
  unit: z.string(),
  next_due: z.string().nullish().transform((v) => v || null),
  last_done: z.string().nullish().transform((v) => v || null),
  state: z.string(),
  open_task_id: str,
  log: z.array(z.object({ id: z.string(), day: z.string(), by: str, notes: str, on_time: z.boolean().nullish().transform((v) => v ?? true) })).nullish().transform((v) => v ?? []),
});
export type PlannerSchedule = z.infer<typeof plannerScheduleSchema>;

export const usePlannerTasks = (enabled = true) =>
  useQuery({ queryKey: ["planner", "tasks"], queryFn: () => apiFetch(`${PLANNER_API}/tasks`, z.object({ tasks: z.array(plannerTaskSchema).nullish().transform((v) => v ?? []) })).then((r) => r.tasks), enabled, retry: false });
export const usePlannerSchedules = (enabled = true) =>
  useQuery({ queryKey: ["planner", "maintenance"], queryFn: () => apiFetch(`${PLANNER_API}/maintenance`, z.object({ schedules: z.array(plannerScheduleSchema).nullish().transform((v) => v ?? []) })).then((r) => r.schedules), enabled, retry: false });

/** Opens the suggested task in the Planner, then records it on the prediction, so it is not suggested again. */
export function useCreatePlannerTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ prediction, title, priority, due, description, checklist, link, linkTitle }: { prediction: Prediction; title: string; priority: string; due: string; description: string; checklist: string[]; link: string; linkTitle: string }) => {
      const task = await apiFetch(
        `${PLANNER_API}/tasks`,
        plannerTaskSchema,
        send("POST", {
          title,
          kind: prediction.suggested.kind,
          priority,
          status: "todo",
          due,
          description,
          stations: prediction.station ? [prediction.station] : [],
          estimate_hours: prediction.suggested.estimate_hours,
          checklist: checklist.map((text) => ({ text, done: false })),
          links: [{ title: linkTitle, url: link }],
        }),
      );
      return apiFetch(`${TWIN_API}/predictions/${enc(prediction.id)}/task`, predictionSchema, send("POST", { task_id: task.id, task_name: task.name }));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: twinKeys.predictions });
      qc.invalidateQueries({ queryKey: ["twin", "summary"] });
      qc.invalidateQueries({ queryKey: ["planner"] });
    },
  });
}
