import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  alarmRecordSchema, alarmSchema, detectionSchema, familiesSchema, familySchema, matrixSchema, rateSeriesSchema, retractionOf, runDetailSchema, runSchema, summarySchema, templateSchema, traceSchema,
  volcanoSchema, waveformsSchema,
} from "./schemas";

export const SIM_API = "/api/similarity/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

const LIVE = 60_000;
const k = (...parts: unknown[]) => ["similarity", ...parts] as const;

export const useVolcanoes = () =>
  useQuery({ queryKey: k("volcanoes"), queryFn: () => apiFetch(`${SIM_API}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) })).then((r) => r.volcanoes), staleTime: 60_000 });
export const useSummary = (volcano: string | null) =>
  useQuery({ queryKey: k("summary", volcano), queryFn: () => apiFetch(`${SIM_API}/summary?${qs({ volcano })}`, summarySchema), enabled: !!volcano, refetchInterval: LIVE });
export const useFamilies = (volcano: string | null, start?: string) =>
  useQuery({ queryKey: k("families", volcano, start), queryFn: () => apiFetch(`${SIM_API}/families?${qs({ volcano, start })}`, familiesSchema), enabled: !!volcano, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useFamily = (id: string) => useQuery({ queryKey: k("family", id), queryFn: () => apiFetch(`${SIM_API}/families/${enc(id)}`, familySchema) });
export const useWaveforms = (id: string) => useQuery({ queryKey: k("waveforms", id), queryFn: () => apiFetch(`${SIM_API}/families/${enc(id)}/waveforms?limit=60`, waveformsSchema), staleTime: 120_000 });
export const useMatrix = (id: string) => useQuery({ queryKey: k("matrix", id), queryFn: () => apiFetch(`${SIM_API}/families/${enc(id)}/matrix`, matrixSchema), staleTime: 120_000 });
export const useRate = (id: string, start?: string) =>
  useQuery({ queryKey: k("rate", id, start), queryFn: () => apiFetch(`${SIM_API}/families/${enc(id)}/rate?${qs({ start })}`, rateSeriesSchema), placeholderData: keepPreviousData });
export const useTemplates = (volcano: string | null) =>
  useQuery({ queryKey: k("templates", volcano), queryFn: () => apiFetch(`${SIM_API}/templates?${qs({ volcano })}`, z.object({ templates: z.array(templateSchema) })).then((r) => r.templates), enabled: !!volcano });
export const useTemplate = (id: string | null) => useQuery({ queryKey: k("template", id), queryFn: () => apiFetch(`${SIM_API}/templates/${enc(id ?? "")}`, templateSchema), enabled: !!id, staleTime: 300_000 });
export const useRuns = (volcano: string | null) =>
  useQuery({
    queryKey: k("runs", volcano),
    queryFn: () => apiFetch(`${SIM_API}/runs?${qs({ volcano })}`, z.object({ runs: z.array(runSchema) })).then((r) => r.runs),
    enabled: !!volcano,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "queued" || r.status === "running") ? 5_000 : LIVE),
  });
export const useRun = (id: string) =>
  useQuery({
    queryKey: k("run", id),
    queryFn: () => apiFetch(`${SIM_API}/runs/${enc(id)}`, runDetailSchema),
    refetchInterval: (q) => {
      const r = q.state.data;
      return r && (r.status === "queued" || r.status === "running" || retractionOf(r)?.status === "running") ? 5_000 : false;
    },
  });
export const useTrace = (run: string, template: string | null, start: string | null, end: string | null, maxPoints: number) =>
  useQuery({
    queryKey: k("trace", run, template, start, end, maxPoints),
    queryFn: () => apiFetch(`${SIM_API}/runs/${enc(run)}/trace?${qs({ template, start, end, max_points: Math.round(maxPoints) })}`, traceSchema),
    enabled: !!template,
    placeholderData: keepPreviousData,
  });
export const useDetections = (volcano: string | null, start: string, end?: string) =>
  useQuery({ queryKey: k("detections", volcano, start, end), queryFn: () => apiFetch(`${SIM_API}/detections?${qs({ volcano, start, end })}`, z.object({ detections: z.array(detectionSchema) })).then((r) => r.detections), enabled: !!volcano });
export const useAlarms = (volcano: string | null) =>
  useQuery({ queryKey: k("alarms", volcano), queryFn: () => apiFetch(`${SIM_API}/alarms?${qs({ volcano })}`, z.object({ alarms: z.array(alarmSchema), history: z.array(alarmRecordSchema) })), enabled: !!volcano, refetchInterval: LIVE });

function useSimMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["similarity"] }) });
}

export const usePatchFamily = () => useSimMutation(({ id, label, note }: { id: string; label?: string; note?: string }) => apiFetch(`${SIM_API}/families/${enc(id)}`, z.unknown(), send("PATCH", { label, note })));
export const useCreateTemplate = () =>
  useSimMutation((body: { family_id?: string; event_id?: string; name?: string }) => apiFetch(`${SIM_API}/templates`, templateSchema, send("POST", body)));
export const usePatchTemplate = () => useSimMutation(({ id, ...body }: { id: string; name?: string; active?: boolean }) => apiFetch(`${SIM_API}/templates/${enc(id)}`, templateSchema, send("PATCH", body)));
export const useDeleteTemplate = () => useSimMutation((id: string) => apiFetch(`${SIM_API}/templates/${enc(id)}`, z.unknown(), send("DELETE")));
export const useCreateRun = () =>
  useSimMutation((body: { templates: string[]; start: string; end: string; post: boolean }) => apiFetch(`${SIM_API}/runs`, runSchema, send("POST", body)));
export const useRetractRun = () =>
  useSimMutation(({ id, below_cc }: { id: string; below_cc?: number }) => apiFetch(`${SIM_API}/runs/${enc(id)}/retract`, runSchema, send("POST", below_cc === undefined ? {} : { below_cc })));
export const useCancelRun = () => useSimMutation((id: string) => apiFetch(`${SIM_API}/runs/${enc(id)}/cancel`, runSchema, send("POST")));
