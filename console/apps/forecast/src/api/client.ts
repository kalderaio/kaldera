import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch } from "@openkaldera/sdk";
import {
  backtestSchema, ccfSchema, criteriaEntrySchema, criteriaInputsSchema, criteriaStateSchema, dvvSeriesSchema, eventVolcanoesSchema, inputsSchema, pairsSchema, previewSchema, seismicitySchema, storedFitSchema,
  tiltSeriesSchema, tiltStationsSchema, volcanoSchema, type CriteriaDoc, type CriteriaEntry, type Criterion, type FfmInput,
} from "./schemas";

export const FC_API = "/api/forecast/v1";
export const ALARMS_API = "/api/alarms/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

const LIVE = 60_000;
const k = (...parts: unknown[]) => ["forecast", ...parts] as const;
const ck = (...parts: unknown[]) => ["alarms", "criteria", ...parts] as const;

export const useVolcanoes = (enabled = true) =>
  useQuery({ queryKey: k("volcanoes"), queryFn: () => apiFetch(`${FC_API}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) })).then((r) => r.volcanoes), enabled, staleTime: 60_000 });
/** Every volcano the events catalogue serves: the Rules page's list, which needs no forecast right. */
export const useEventVolcanoes = (enabled = true) =>
  useQuery({ queryKey: ["events", "volcanoes", "forecast"], queryFn: () => apiFetch("/api/events/v1/volcanoes", eventVolcanoesSchema).then((r) => r.volcanoes), enabled, staleTime: 600_000 });
export const useFfmInputs = () => useQuery({ queryKey: k("inputs"), queryFn: () => apiFetch(`${FC_API}/inputs`, inputsSchema), staleTime: 600_000 });
export const useFits = (volcano: string | null) =>
  useQuery({ queryKey: k("fits", volcano), queryFn: () => apiFetch(`${FC_API}/ffm/fits?${qs({ volcano })}`, z.object({ fits: z.array(storedFitSchema) })).then((r) => r.fits), enabled: !!volcano });
export const useFit = (id: string | null) => useQuery({ queryKey: k("fit", id), queryFn: () => apiFetch(`${FC_API}/ffm/fits/${enc(id ?? "")}`, storedFitSchema), enabled: !!id, staleTime: 300_000 });
export const usePairs = (volcano: string | null) =>
  useQuery({ queryKey: k("pairs", volcano), queryFn: () => apiFetch(`${FC_API}/dvv/pairs?${qs({ volcano })}`, pairsSchema), enabled: !!volcano, refetchInterval: LIVE });
export const useDvv = (volcano: string | null, start?: string, end?: string) =>
  useQuery({ queryKey: k("dvv", volcano, start, end), queryFn: () => apiFetch(`${FC_API}/dvv/series?${qs({ volcano, start, end })}`, dvvSeriesSchema), enabled: !!volcano, placeholderData: keepPreviousData, refetchInterval: LIVE });
export const useCcf = (volcano: string | null, pair: string | null, start?: string, end?: string) =>
  useQuery({ queryKey: k("ccf", volcano, pair, start, end), queryFn: () => apiFetch(`${FC_API}/dvv/ccf?${qs({ volcano, pair, start, end })}`, ccfSchema), enabled: !!volcano && !!pair, placeholderData: keepPreviousData });

export type FitBody = {
  volcano: string;
  input: FfmInput;
  start?: string;
  end?: string;
  bin_h?: number;
  methods?: string[];
  p?: number | null;
  fit_start?: string | null;
  observed_tf?: string | null;
};

export const usePreview = () => useMutation({ mutationFn: (b: FitBody) => apiFetch(`${FC_API}/ffm/preview`, previewSchema, send("POST", b)) });

function useFcMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["forecast"] }) });
}
export const useSaveFit = () => useFcMutation((b: FitBody & { label: string; note?: string }) => apiFetch(`${FC_API}/ffm/fits`, storedFitSchema, send("POST", b)));
export const useDeleteFit = () => useFcMutation((id: string) => apiFetch(`${FC_API}/ffm/fits/${enc(id)}`, z.unknown(), send("DELETE")));
export const useRecompute = () =>
  useFcMutation((b: { volcano: string; from?: string }) => apiFetch(`${FC_API}/dvv/recompute`, z.object({ volcano: z.string(), from: z.string(), requested_by: z.string() }), send("POST", b)));

/** The volcano's criteria document; a volcano without one is version 0 with no rules. */
export const useCriteria = (volcano: string | null) =>
  useQuery({
    queryKey: ck("doc", volcano),
    queryFn: async (): Promise<CriteriaEntry> => {
      try {
        return await apiFetch(`${ALARMS_API}/criteria/${enc(volcano ?? "")}`, criteriaEntrySchema);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return { scope: volcano ?? "", version: 0, doc: { rules: [] }, updated_by: "", updated_at: "", note: "" };
        throw e;
      }
    },
    enabled: !!volcano,
  });
export const useCriteriaHistory = (volcano: string | null) =>
  useQuery({ queryKey: ck("history", volcano), queryFn: () => apiFetch(`${ALARMS_API}/criteria/${enc(volcano ?? "")}/history`, z.object({ versions: z.array(criteriaEntrySchema) })).then((r) => r.versions), enabled: !!volcano });
export const useCriteriaInputs = (volcano: string | null) =>
  useQuery({ queryKey: ck("inputs", volcano), queryFn: () => apiFetch(`${ALARMS_API}/criteria-inputs?${qs({ volcano })}`, criteriaInputsSchema), enabled: !!volcano, staleTime: 120_000 });
export const useCriteriaState = (volcano: string | null) =>
  useQuery({ queryKey: ck("state", volcano), queryFn: () => apiFetch(`${ALARMS_API}/criteria-state?${qs({ volcano })}`, criteriaStateSchema), enabled: !!volcano, refetchInterval: LIVE });

function useCriteriaMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["alarms", "criteria"] }) });
}
export const usePutCriteria = () =>
  useCriteriaMutation(({ volcano, version, doc, note }: { volcano: string; version: number; doc: CriteriaDoc; note: string }) =>
    apiFetch(`${ALARMS_API}/criteria/${enc(volcano)}`, criteriaEntrySchema, send("PUT", { version, doc, note })),
  );
export const useRollbackCriteria = () =>
  useCriteriaMutation(({ volcano, to, version }: { volcano: string; to: number; version: number }) => apiFetch(`${ALARMS_API}/criteria/${enc(volcano)}/rollback`, criteriaEntrySchema, send("POST", { to, version })));
export const useBacktest = () =>
  useMutation({ mutationFn: (b: { volcano: string; rule: Criterion; start?: string; end?: string; step_s?: number }) => apiFetch(`${ALARMS_API}/criteria-backtest`, backtestSchema, send("POST", b)) });

/** Daily (or hourly) event counts from the events service. */
export const useSeismicity = (volcano: string | null, start: string, end: string, bin: "day" | "hour" = "day") =>
  useQuery({ queryKey: ["events", "seismicity", volcano, start, end, bin], queryFn: () => apiFetch(`/api/events/v1/seismicity?${qs({ volcano, start, end, bin })}`, seismicitySchema), enabled: !!volcano, retry: false, staleTime: 120_000 });
export const useTiltStations = (volcano: string | null) =>
  useQuery({ queryKey: ["deformation", volcano, "tilt", "fc-stations"], queryFn: () => apiFetch(`/api/deformation/v1/tilt/stations?${qs({ volcano })}`, tiltStationsSchema).then((r) => r.stations.map((s) => s.station)), enabled: !!volcano, retry: false, staleTime: 300_000 });
export const useTilt = (volcano: string | null, station: string | null, from: string, to: string) =>
  useQuery({ queryKey: ["deformation", volcano, "tilt", station, from, to, "fc"], queryFn: () => apiFetch(`/api/deformation/v1/tilt/series?${qs({ volcano, station, from, to })}`, tiltSeriesSchema), enabled: !!volcano && !!station, retry: false, staleTime: 120_000 });
