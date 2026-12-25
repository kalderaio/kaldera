import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  alarmRecordSchema, alarmSchema, cameraSchema, cameraSettingsSchema, frameSchema, historySchema, hotspotsSchema, importResultSchema, importsSchema, overviewSchema, seriesSchema,
  settingsEntrySchema, volcanoSchema, vrpSchema,
} from "./schemas";

export const THERMAL_API = "/api/thermal/v1";

const enc = encodeURIComponent;
const qs = (p: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

const LIVE = 30_000;
const k = (...parts: unknown[]) => ["thermal", ...parts] as const;

export const useOverview = (volcano: string | null) =>
  useQuery({ queryKey: k("overview", volcano), queryFn: () => apiFetch(`${THERMAL_API}/overview?${qs({ volcano })}`, overviewSchema), enabled: !!volcano, refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useVolcanoes = () =>
  useQuery({ queryKey: k("volcanoes"), queryFn: () => apiFetch(`${THERMAL_API}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) })).then((r) => r.volcanoes) });
export const useCameras = (volcano: string | null) =>
  useQuery({ queryKey: k("cameras", volcano), queryFn: () => apiFetch(`${THERMAL_API}/cameras?${qs({ volcano })}`, z.object({ cameras: z.array(cameraSchema) })).then((r) => r.cameras), enabled: !!volcano, refetchInterval: LIVE });
export const useCamera = (sid: string) =>
  useQuery({ queryKey: k("camera", sid), queryFn: () => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}`, cameraSchema), refetchInterval: LIVE });
export const useSeries = (sid: string, from: string, to: string) =>
  useQuery({ queryKey: k("series", sid, from, to), queryFn: () => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}/series?${qs({ from, to })}`, seriesSchema), refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useFrames = (sid: string, from: string, to: string) =>
  useQuery({
    queryKey: k("frames", sid, from, to),
    queryFn: () => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}/frames?${qs({ from, to, limit: 500 })}`, z.object({ frames: z.array(frameSchema) })).then((r) => r.frames),
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });
export const useCameraSettings = (sid: string) =>
  useQuery({ queryKey: k("camera-settings", sid), queryFn: () => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}/settings`, cameraSettingsSchema) });
export const useCameraHistory = (sid: string) =>
  useQuery({ queryKey: k("camera-history", sid), queryFn: () => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}/settings/history`, historySchema).then((r) => r.versions) });
export const useVolcanoSettings = (volcano: string | null) =>
  useQuery({ queryKey: k("volcano-settings", volcano), queryFn: () => apiFetch(`${THERMAL_API}/volcanoes/${enc(volcano ?? "")}/settings`, settingsEntrySchema), enabled: !!volcano });
export const useVolcanoHistory = (volcano: string | null) =>
  useQuery({ queryKey: k("volcano-history", volcano), queryFn: () => apiFetch(`${THERMAL_API}/volcanoes/${enc(volcano ?? "")}/settings/history`, historySchema).then((r) => r.versions), enabled: !!volcano });
export const useHotspots = (volcano: string | null, from: string) =>
  useQuery({ queryKey: k("hotspots", volcano, from), queryFn: () => apiFetch(`${THERMAL_API}/hotspots?${qs({ volcano, from })}`, hotspotsSchema), enabled: !!volcano, refetchInterval: 5 * 60_000, placeholderData: keepPreviousData });
export const useVrp = (volcano: string | null, from: string) =>
  useQuery({ queryKey: k("vrp", volcano, from), queryFn: () => apiFetch(`${THERMAL_API}/hotspots/vrp?${qs({ volcano, from })}`, vrpSchema), enabled: !!volcano, refetchInterval: 5 * 60_000, placeholderData: keepPreviousData });
export const useImports = () => useQuery({ queryKey: k("imports"), queryFn: () => apiFetch(`${THERMAL_API}/hotspots/imports`, importsSchema) });
export const useAlarms = (volcano: string | null) =>
  useQuery({ queryKey: k("alarms", volcano), queryFn: () => apiFetch(`${THERMAL_API}/alarms?${qs({ volcano })}`, z.object({ alarms: z.array(alarmSchema), history: z.array(alarmRecordSchema) })), enabled: !!volcano, refetchInterval: LIVE });

function useThermalMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["thermal"] }) });
}

const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });
export type SettingsChange = { version: number; doc: Record<string, unknown> | null; note: string };
const changed = settingsEntrySchema.extend({ changes: z.array(z.unknown()) });

export const useSaveCamera = () => useThermalMutation(({ sid, change }: { sid: string; change: SettingsChange }) => apiFetch(`${THERMAL_API}/cameras/${enc(sid)}/settings`, changed, put(change)));
export const useSaveVolcano = () => useThermalMutation(({ volcano, change }: { volcano: string; change: SettingsChange }) => apiFetch(`${THERMAL_API}/volcanoes/${enc(volcano)}/settings`, changed, put(change)));
export const useImportHotspots = () =>
  useThermalMutation(({ file, filename, dryRun }: { file: Blob; filename: string; dryRun: boolean }) =>
    apiFetch(`${THERMAL_API}/hotspots/import?${qs({ filename, dry_run: dryRun ? "true" : "" })}`, importResultSchema, { method: "POST", body: file, headers: { "Content-Type": "text/csv" } }));
