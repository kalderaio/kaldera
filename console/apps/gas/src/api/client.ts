import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  alarmRecordSchema, alarmSchema, campaignSchema, dailySchema, fumaroleSchema, importResultSchema, instrumentSchema, overviewSchema, readingSchema, sampleSchema,
  scanDetailSchema, scanSchema, thresholdsSchema, traverseSchema, trendsSchema, type Instrument, type Quality, type Thresholds,
} from "./schemas";

export const GAS_API = "/api/gas/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

const LIVE = 60_000;
const k = (...parts: unknown[]) => ["gas", ...parts] as const;

export const useOverview = (volcano: string | null) =>
  useQuery({ queryKey: k("overview", volcano), queryFn: () => apiFetch(`${GAS_API}/overview?${qs({ volcano })}`, overviewSchema), enabled: !!volcano, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useInstruments = (volcano: string | null) =>
  useQuery({ queryKey: k("instruments", volcano), queryFn: () => apiFetch(`${GAS_API}/instruments?${qs({ volcano })}`, z.object({ instruments: z.array(instrumentSchema) })).then((r) => r.instruments), enabled: !!volcano, staleTime: 60_000 });
export const useScans = (instrument: string | null, from: string) =>
  useQuery({ queryKey: k("scans", instrument, from), queryFn: () => apiFetch(`${GAS_API}/scans?${qs({ instrument, from })}`, z.object({ scans: z.array(scanSchema) })).then((r) => r.scans), enabled: !!instrument, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useScan = (id: string | null) =>
  useQuery({ queryKey: k("scan", id), queryFn: () => apiFetch(`${GAS_API}/scans/${enc(id ?? "")}`, scanDetailSchema), enabled: !!id });
export const useDailyFlux = (volcano: string | null, days: number) =>
  useQuery({ queryKey: k("daily", volcano, days), queryFn: () => apiFetch(`${GAS_API}/flux/daily?${qs({ volcano, days })}`, z.object({ days: z.array(dailySchema) })).then((r) => r.days), enabled: !!volcano, refetchInterval: LIVE });
export const useTraverses = (volcano: string | null) =>
  useQuery({ queryKey: k("traverses", volcano), queryFn: () => apiFetch(`${GAS_API}/traverses?${qs({ volcano })}`, z.object({ traverses: z.array(traverseSchema) })).then((r) => r.traverses), enabled: !!volcano });
export const useTraverse = (id: string | null) =>
  useQuery({ queryKey: k("traverse", id), queryFn: () => apiFetch(`${GAS_API}/traverses/${enc(id ?? "")}`, traverseSchema), enabled: !!id });
export const useReadings = (volcano: string | null, from: string) =>
  useQuery({ queryKey: k("readings", volcano, from), queryFn: () => apiFetch(`${GAS_API}/multigas?${qs({ volcano, from })}`, z.object({ readings: z.array(readingSchema) })).then((r) => r.readings), enabled: !!volcano, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useFumaroles = (volcano: string | null) =>
  useQuery({ queryKey: k("fumaroles", volcano), queryFn: () => apiFetch(`${GAS_API}/fumaroles?${qs({ volcano })}`, z.object({ fumaroles: z.array(fumaroleSchema) })).then((r) => r.fumaroles), enabled: !!volcano, staleTime: 60_000 });
export const useCampaigns = (volcano: string | null) =>
  useQuery({ queryKey: k("campaigns", volcano), queryFn: () => apiFetch(`${GAS_API}/campaigns?${qs({ volcano })}`, z.object({ campaigns: z.array(campaignSchema) })).then((r) => r.campaigns), enabled: !!volcano });
export const useSamples = (volcano: string | null) =>
  useQuery({ queryKey: k("samples", volcano), queryFn: () => apiFetch(`${GAS_API}/samples?${qs({ volcano })}`, z.object({ samples: z.array(sampleSchema) })).then((r) => r.samples), enabled: !!volcano });
export const useCampaign = (id: string) =>
  useQuery({ queryKey: k("campaign", id), queryFn: () => apiFetch(`${GAS_API}/campaigns/${enc(id)}`, z.object({ campaign: campaignSchema, samples: z.array(sampleSchema) })) });
export const useThresholds = (volcano: string | null) =>
  useQuery({ queryKey: k("thresholds", volcano), queryFn: () => apiFetch(`${GAS_API}/thresholds?${qs({ volcano })}`, thresholdsSchema), enabled: !!volcano });
export const useAlarms = (volcano: string | null) =>
  useQuery({ queryKey: k("alarms", volcano), queryFn: () => apiFetch(`${GAS_API}/alarms?${qs({ volcano })}`, z.object({ alarms: z.array(alarmSchema), history: z.array(alarmRecordSchema) })), enabled: !!volcano, refetchInterval: LIVE });
export const useTrends = (volcano: string | null, days: number) =>
  useQuery({ queryKey: k("trends", volcano, days), queryFn: () => apiFetch(`${GAS_API}/trends?${qs({ volcano, days })}`, trendsSchema), enabled: !!volcano, placeholderData: keepPreviousData, staleTime: 120_000 });

function useGasMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["gas"] }) });
}

const none = z.unknown();

export const useReviewScan = () => useGasMutation(({ id, quality, note }: { id: string; quality: Quality; note: string }) => apiFetch(`${GAS_API}/scans/${enc(id)}/review`, scanSchema, send("PUT", { quality, note })));
export const useReviewReading = () => useGasMutation(({ id, quality, note }: { id: string; quality: Quality; note: string }) => apiFetch(`${GAS_API}/multigas/${enc(id)}/review`, readingSchema, send("PUT", { quality, note })));

export type InstrumentInput = Partial<Omit<Instrument, "name" | "origin">>;
export const useSaveInstrument = () =>
  useGasMutation(({ id, body }: { id?: string; body: InstrumentInput }) => apiFetch(id ? `${GAS_API}/instruments/${enc(id)}` : `${GAS_API}/instruments`, instrumentSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteInstrument = () => useGasMutation((id: string) => apiFetch(`${GAS_API}/instruments/${enc(id)}`, none, send("DELETE")));
export const useSaveFumarole = () =>
  useGasMutation(({ id, body }: { id?: string; body: Record<string, unknown> }) => apiFetch(id ? `${GAS_API}/fumaroles/${enc(id)}` : `${GAS_API}/fumaroles`, fumaroleSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteFumarole = () => useGasMutation((id: string) => apiFetch(`${GAS_API}/fumaroles/${enc(id)}`, none, send("DELETE")));
export type ThresholdsInput = Omit<Thresholds, "name" | "volcano_id" | "updated_by" | "updated_at" | "defaults_in_use">;
export const useSaveThresholds = () => useGasMutation(({ volcano, body }: { volcano: string; body: ThresholdsInput }) => apiFetch(`${GAS_API}/thresholds/${enc(volcano)}`, thresholdsSchema, send("PUT", body)));

export const useSaveCampaign = () =>
  useGasMutation(({ id, body }: { id?: string; body: Record<string, unknown> }) => apiFetch(id ? `${GAS_API}/campaigns/${enc(id)}` : `${GAS_API}/campaigns`, campaignSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteCampaign = () => useGasMutation((id: string) => apiFetch(`${GAS_API}/campaigns/${enc(id)}`, none, send("DELETE")));
export const useSaveSample = () =>
  useGasMutation(({ id, body }: { id?: string; body: Record<string, unknown> }) => apiFetch(id ? `${GAS_API}/samples/${enc(id)}` : `${GAS_API}/samples`, sampleSchema, send(id ? "PATCH" : "POST", body)));
export const useDeleteSample = () => useGasMutation((id: string) => apiFetch(`${GAS_API}/samples/${enc(id)}`, none, send("DELETE")));
export const useCustody = () =>
  useGasMutation(({ id, body }: { id: string; body: { action: string; holder?: string; note?: string } }) => apiFetch(`${GAS_API}/samples/${enc(id)}/custody`, sampleSchema, send("POST", body)));
export const useEnterResults = () => useGasMutation(({ id, body }: { id: string; body: Record<string, unknown> }) => apiFetch(`${GAS_API}/samples/${enc(id)}/results`, sampleSchema, send("PUT", body)));

export const useDeleteTraverse = () => useGasMutation((id: string) => apiFetch(`${GAS_API}/traverses/${enc(id)}`, none, send("DELETE")));
export const useCreateTraverse = () => useGasMutation((body: Record<string, unknown>) => apiFetch(`${GAS_API}/traverses`, traverseSchema, send("POST", body)));

export const useImport = () => useGasMutation((body: { kind: string; instrument_id?: string; campaign_id?: string; csv: string; dry_run: boolean }) => apiFetch(`${GAS_API}/import`, importResultSchema, send("POST", body)));
