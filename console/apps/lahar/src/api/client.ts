import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  alarmSchema, alarmsResponse, detectorSchema, detectorsResponse, flowEventSchema, flowEventsResponse, flowSeriesSchema, gaugeSchema, gaugesResponse, laharSchema,
  laharsResponse, overviewSchema, pointSchema, pointsResponse, rainHistorySchema, rainSeriesSchema, riverSchema, riversResponse,
  type Detector, type DownstreamPoint, type Gauge, type Lahar, type River, type Thresholds,
} from "./schemas";

export const LAHAR_API = "/api/lahar/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | number | null | undefined>) => new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

export const lk = {
  all: ["lahar"] as const,
  overview: (volcano: string) => ["lahar", "overview", volcano] as const,
  rivers: (volcano: string) => ["lahar", "rivers", volcano] as const,
  points: ["lahar", "points"] as const,
  gauges: ["lahar", "gauges"] as const,
  detectors: ["lahar", "detectors"] as const,
  rain: (p: object) => ["lahar", "rain", p] as const,
  history: (p: object) => ["lahar", "history", p] as const,
  flow: (p: object) => ["lahar", "flow", p] as const,
  events: (p: object) => ["lahar", "flow-events", p] as const,
  event: (id: string) => ["lahar", "flow-events", "one", id] as const,
  alarms: (volcano: string) => ["lahar", "alarms", volcano] as const,
  lahars: (p: object) => ["lahar", "lahars", p] as const,
};

/** Live data refreshes every minute; the alarm state is what an observer watches. */
const LIVE = 60_000;

export const useOverview = (volcano: string | null) =>
  useQuery({ queryKey: lk.overview(volcano ?? ""), queryFn: () => apiFetch(`${LAHAR_API}/overview?${qs({ volcano })}`, overviewSchema), enabled: volcano !== null, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useRivers = (volcano: string | null) =>
  useQuery({ queryKey: lk.rivers(volcano ?? ""), queryFn: () => apiFetch(`${LAHAR_API}/rivers?${qs({ volcano })}`, riversResponse).then((r) => r.rivers), enabled: volcano !== null, staleTime: 60_000 });
export const usePoints = () => useQuery({ queryKey: lk.points, queryFn: () => apiFetch(`${LAHAR_API}/points`, pointsResponse).then((r) => r.points), staleTime: 60_000 });
export const useGauges = () => useQuery({ queryKey: lk.gauges, queryFn: () => apiFetch(`${LAHAR_API}/gauges`, gaugesResponse).then((r) => r.gauges), staleTime: 60_000 });
export const useDetectors = () => useQuery({ queryKey: lk.detectors, queryFn: () => apiFetch(`${LAHAR_API}/detectors`, detectorsResponse).then((r) => r.detectors), staleTime: 60_000 });

export type SeriesTarget = { gauge?: string; river?: string };
export const useRainSeries = (t: SeriesTarget | null, from: string, to: string, step: 600 | 3600) => {
  const p = { ...t, from, to, step };
  return useQuery({ queryKey: lk.rain(p), queryFn: () => apiFetch(`${LAHAR_API}/rain/series?${qs(p)}`, rainSeriesSchema), enabled: !!t, placeholderData: keepPreviousData, refetchInterval: LIVE });
};
export const useRainHistory = (t: SeriesTarget | null, days: number) => {
  const p = { ...t, days };
  return useQuery({ queryKey: lk.history(p), queryFn: () => apiFetch(`${LAHAR_API}/rain/history?${qs(p)}`, rainHistorySchema), enabled: !!t, placeholderData: keepPreviousData, staleTime: 300_000 });
};
export const useFlowSeries = (detector: string, from: string, to: string) => {
  const p = { detector, from, to };
  return useQuery({ queryKey: lk.flow(p), queryFn: () => apiFetch(`${LAHAR_API}/flow/series?${qs(p)}`, flowSeriesSchema), placeholderData: keepPreviousData, refetchInterval: LIVE });
};
export const useFlowEvents = (p: { river?: string; status?: string } = {}) =>
  useQuery({ queryKey: lk.events(p), queryFn: () => apiFetch(`${LAHAR_API}/flow-events?${qs(p)}`, flowEventsResponse).then((r) => r.events), refetchInterval: LIVE });
export const useFlowEvent = (id: string) => useQuery({ queryKey: lk.event(id), queryFn: () => apiFetch(`${LAHAR_API}/flow-events/${enc(id)}`, flowEventSchema), refetchInterval: LIVE });
export const useAlarms = (volcano: string | null) =>
  useQuery({ queryKey: lk.alarms(volcano ?? ""), queryFn: () => apiFetch(`${LAHAR_API}/alarms?${qs({ volcano })}`, alarmsResponse).then((r) => r.alarms), enabled: volcano !== null, refetchInterval: LIVE });
export const useLahars = (p: { river?: string; season?: string }) =>
  useQuery({ queryKey: lk.lahars(p), queryFn: () => apiFetch(`${LAHAR_API}/lahars?${qs(p)}`, laharsResponse), placeholderData: keepPreviousData });

/** Every change can move an alarm, so it refreshes all the app shows. */
function useLaharMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: lk.all }) });
}

const none = z.unknown();

export type RiverInput = Partial<Pick<River, "display_name" | "volcano_id" | "sector" | "catchment" | "channel" | "deposit">>;
export const useSaveRiver = () =>
  useLaharMutation(({ id, body }: { id?: string; body: RiverInput }) => apiFetch(id ? `${LAHAR_API}/rivers/${enc(id)}` : `${LAHAR_API}/rivers`, riverSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteRiver = () => useLaharMutation((id: string) => apiFetch(`${LAHAR_API}/rivers/${enc(id)}`, none, send("DELETE")));
export const useSaveThresholds = () => useLaharMutation(({ id, body }: { id: string; body: Thresholds }) => apiFetch(`${LAHAR_API}/rivers/${enc(id)}/thresholds`, riverSchema, send("PUT", body)));
export const useSaveWarningSetup = () => useLaharMutation(({ id, body }: { id: string; body: River["warning"] }) => apiFetch(`${LAHAR_API}/rivers/${enc(id)}/warning`, riverSchema, send("PUT", body)));

export type PointInput = Partial<Omit<DownstreamPoint, "name" | "id">>;
export const useSavePoint = () =>
  useLaharMutation(({ id, body }: { id?: string; body: PointInput }) => apiFetch(id ? `${LAHAR_API}/points/${enc(id)}` : `${LAHAR_API}/points`, pointSchema, send(id ? "PATCH" : "POST", body)));
export const useDeletePoint = () => useLaharMutation((id: string) => apiFetch(`${LAHAR_API}/points/${enc(id)}`, none, send("DELETE")));

export type GaugeInput = Partial<Omit<Gauge, "name" | "id">>;
export const useSaveGauge = () =>
  useLaharMutation(({ id, body }: { id?: string; body: GaugeInput }) => apiFetch(id ? `${LAHAR_API}/gauges/${enc(id)}` : `${LAHAR_API}/gauges`, gaugeSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteGauge = () => useLaharMutation((id: string) => apiFetch(`${LAHAR_API}/gauges/${enc(id)}`, none, send("DELETE")));

export type DetectorInput = Partial<Omit<Detector, "name" | "id">>;
export const useSaveDetector = () =>
  useLaharMutation(({ id, body }: { id?: string; body: DetectorInput }) => apiFetch(id ? `${LAHAR_API}/detectors/${enc(id)}` : `${LAHAR_API}/detectors`, detectorSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteDetector = () => useLaharMutation((id: string) => apiFetch(`${LAHAR_API}/detectors/${enc(id)}`, none, send("DELETE")));

export const useReviewFlow = () =>
  useLaharMutation(({ id, decision, note }: { id: string; decision: "confirm" | "reject"; note: string }) => apiFetch(`${LAHAR_API}/flow-events/${enc(id)}/${decision}`, flowEventSchema, send("POST", { note })));
export const useAcknowledge = () => useLaharMutation(({ river, note }: { river: string; note: string }) => apiFetch(`${LAHAR_API}/alarms/${enc(river)}/acknowledge`, alarmSchema, send("POST", { note })));
export const useRecordWarning = () =>
  useLaharMutation(({ river, broadcast_id, title }: { river: string; broadcast_id: string; title: string }) => apiFetch(`${LAHAR_API}/alarms/${enc(river)}/warnings`, alarmSchema, send("POST", { broadcast_id, title })));

export type LaharInput = Partial<Omit<Lahar, "name" | "id" | "season" | "created_by" | "created_at" | "updated_at">>;
export const useSaveLahar = () =>
  useLaharMutation(({ id, body }: { id?: string; body: LaharInput }) => apiFetch(id ? `${LAHAR_API}/lahars/${enc(id)}` : `${LAHAR_API}/lahars`, laharSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteLahar = () => useLaharMutation((id: string) => apiFetch(`${LAHAR_API}/lahars/${enc(id)}`, none, send("DELETE")));
