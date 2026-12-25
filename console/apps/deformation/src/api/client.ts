import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useSearchParams } from "react-router";
import { apiFetch } from "@openkaldera/sdk";
import {
  baselineSeriesSchema, baselinesResponse, edmLinesResponse, edmMeasurementSchema, edmMeasurementsResponse, eventSchema, eventsResponse, modelSchema, modelsResponse,
  solutionsSchema, stationsResponse, summarySchema, tiltSeriesSchema, tiltStationsResponse, velocitiesResponse,
  type DeformationEvent, type Removable,
} from "./schemas";

export const DEFORMATION_API = "/api/deformation/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | undefined>) => new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => !!e[1])).toString();

export type Win = { from: string; to: string };

/** The volcano the pages look at, from the address (empty: the service's first). */
export const useVolcanoId = () => useSearchParams()[0].get("volcano") ?? "";

export const dfmKeys = {
  all: ["deformation"] as const,
  stations: (v: string) => ["deformation", "stations", v] as const,
  solutions: (v: string, station: string, w: Win, reference: string, remove: Removable[]) => ["deformation", v, "solutions", station, w, reference, remove] as const,
  velocities: (v: string, w: Win, reference: string, seasonal: boolean) => ["deformation", v, "velocities", w, reference, seasonal] as const,
  baselines: (v: string, w: Win) => ["deformation", v, "baselines", w] as const,
  baseline: (v: string, id: string, w: Win) => ["deformation", v, "baselines", id, w] as const,
  tiltStations: (v: string) => ["deformation", v, "tilt"] as const,
  tilt: (v: string, station: string, w: Win) => ["deformation", v, "tilt", station, w] as const,
  edmLines: (v: string, w: Win) => ["deformation", v, "edm", w] as const,
  edm: (v: string, id: string, w: Win) => ["deformation", v, "edm", id, w] as const,
  events: (v: string) => ["deformation", v, "events"] as const,
  models: (v: string) => ["deformation", v, "models"] as const,
  summary: (v: string, w: Win, reference: string) => ["deformation", v, "summary", w, reference] as const,
};

const opts = { placeholderData: keepPreviousData, staleTime: 60_000 };

export const useStations = () => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.stations(v), queryFn: () => apiFetch(`${DEFORMATION_API}/stations?${qs({ volcano: v })}`, stationsResponse), staleTime: 60_000 });
};

export const useSolutions = (station: string | null, w: Win, reference: string, remove: Removable[]) => {
  const v = useVolcanoId();
  return useQuery({
    queryKey: dfmKeys.solutions(v, station ?? "", w, reference, remove),
    queryFn: () => apiFetch(`${DEFORMATION_API}/solutions?${qs({ volcano: v, station: station ?? "", ...w, reference, remove: remove.join(",") || undefined })}`, solutionsSchema),
    enabled: !!station,
    ...opts,
  });
};

export const useSolutionsMany = (stations: string[], w: Win, reference: string, remove: Removable[]) => {
  const v = useVolcanoId();
  return useQueries({
    queries: stations.map((station) => ({
      queryKey: dfmKeys.solutions(v, station, w, reference, remove),
      queryFn: () => apiFetch(`${DEFORMATION_API}/solutions?${qs({ volcano: v, station, ...w, reference, remove: remove.join(",") || undefined })}`, solutionsSchema),
      ...opts,
    })),
  });
};

export const useVelocities = (w: Win, reference: string, seasonal = false) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.velocities(v, w, reference, seasonal), queryFn: () => apiFetch(`${DEFORMATION_API}/velocities?${qs({ volcano: v, ...w, reference, seasonal: String(seasonal) })}`, velocitiesResponse), ...opts });
};

export const useBaselines = (w: Win) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.baselines(v, w), queryFn: () => apiFetch(`${DEFORMATION_API}/baselines?${qs({ volcano: v, ...w })}`, baselinesResponse), ...opts });
};
export const useBaselineSeries = (id: string | null, w: Win) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.baseline(v, id ?? "", w), queryFn: () => apiFetch(`${DEFORMATION_API}/baselines/${enc(id ?? "")}/series?${qs({ volcano: v, ...w })}`, baselineSeriesSchema), enabled: !!id, ...opts });
};

export const useTiltStations = () => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.tiltStations(v), queryFn: () => apiFetch(`${DEFORMATION_API}/tilt/stations?${qs({ volcano: v })}`, tiltStationsResponse).then((r) => r.stations), staleTime: 300_000 });
};
export const useTilt = (station: string | null, w: Win) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.tilt(v, station ?? "", w), queryFn: () => apiFetch(`${DEFORMATION_API}/tilt/series?${qs({ volcano: v, station: station ?? "", ...w })}`, tiltSeriesSchema), enabled: !!station, ...opts });
};

export const useEdmLines = (w: Win) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.edmLines(v, w), queryFn: () => apiFetch(`${DEFORMATION_API}/edm/lines?${qs({ volcano: v, ...w })}`, edmLinesResponse), ...opts });
};
export const useEdmMeasurements = (id: string | null, w: Win) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.edm(v, id ?? "", w), queryFn: () => apiFetch(`${DEFORMATION_API}/edm/lines/${enc(id ?? "")}/measurements?${qs({ volcano: v, ...w })}`, edmMeasurementsResponse).then((r) => r.measurements), enabled: !!id, ...opts });
};

export const useEvents = () => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.events(v), queryFn: () => apiFetch(`${DEFORMATION_API}/events?${qs({ volcano: v })}`, eventsResponse).then((r) => r.events), staleTime: 30_000 });
};
export const useModels = () => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.models(v), queryFn: () => apiFetch(`${DEFORMATION_API}/models?${qs({ volcano: v })}`, modelsResponse).then((r) => r.models), staleTime: 30_000 });
};
export const useSummary = (w: Win, reference: string) => {
  const v = useVolcanoId();
  return useQuery({ queryKey: dfmKeys.summary(v, w, reference), queryFn: () => apiFetch(`${DEFORMATION_API}/summary?${qs({ volcano: v, ...w, reference })}`, summarySchema), ...opts });
};

/** Events change every fit (offsets), so a change refreshes everything the app shows. */
function useDfmMutation<V, R>(fn: (v: V, at: (path: string) => string) => Promise<R>) {
  const qc = useQueryClient();
  const volcano = useVolcanoId();
  const at = (path: string) => `${DEFORMATION_API}${path}${volcano ? `?${qs({ volcano })}` : ""}`;
  return useMutation({ mutationFn: (v: V) => fn(v, at), onSettled: () => qc.invalidateQueries({ queryKey: dfmKeys.all }) });
}

export type EventInput = Partial<Pick<DeformationEvent, "kind" | "at" | "stations" | "title" | "notes" | "step">>;
export const useCreateEvent = () => useDfmMutation((body: EventInput, at) => apiFetch(at("/events"), eventSchema, send("POST", body)));
export const usePatchEvent = () => useDfmMutation(({ id, patch }: { id: string; patch: EventInput }, at) => apiFetch(at(`/events/${enc(id)}`), eventSchema, send("PATCH", patch)));
export const useDeleteEvent = () => useDfmMutation((id: string, at) => apiFetch(at(`/events/${enc(id)}`), z.unknown(), send("DELETE")));

export type MeasurementInput = { measured_at: string; distance_m: number; sigma_mm?: number; temperature_c?: number | null; pressure_hpa?: number | null; campaign?: string; notes?: string };
export const useAddMeasurement = () =>
  useDfmMutation(({ line, body }: { line: string; body: MeasurementInput }, at) => apiFetch(at(`/edm/lines/${enc(line)}/measurements`), edmMeasurementSchema, send("POST", body)));
export const useDeleteMeasurement = () =>
  useDfmMutation(({ line, id }: { line: string; id: string }, at) => apiFetch(at(`/edm/lines/${enc(line)}/measurements/${enc(id)}`), z.unknown(), send("DELETE")));

export type ModelInput = { title?: string; notes?: string; from: string; to: string; reference: string; stations: string[]; depth_min_km: number; depth_max_km: number };
export const useRunModel = () => useDfmMutation((body: ModelInput, at) => apiFetch(at("/models"), modelSchema, send("POST", body)));
export const usePatchModel = () => useDfmMutation(({ id, patch }: { id: string; patch: { title?: string; notes?: string } }, at) => apiFetch(at(`/models/${enc(id)}`), modelSchema, send("PATCH", patch)));
export const useDeleteModel = () => useDfmMutation((id: string, at) => apiFetch(at(`/models/${enc(id)}`), z.unknown(), send("DELETE")));
export const usePreferModel = () => useDfmMutation((id: string, at) => apiFetch(at(`/models/${enc(id)}/prefer`), modelSchema, send("POST")));
