import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const INFRASOUND_API = "/api/infrasound/v1";
export const SETTINGS_BASE = `${INFRASOUND_API}/settings`;

const num = z.number();
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullish().transform((v) => v ?? null);

export const detectionSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano: z.string(),
  array_id: z.string(),
  kind: z.enum(["explosion", "degassing"]),
  onset: z.string(),
  origin: z.string(),
  duration_s: num,
  baz_deg: num,
  baz_dev_deg: num,
  velocity_m_s: num,
  correlation: num,
  peak_pa: num,
  reduced_pa: num,
  distance_km: num,
  asr: opt(num),
  seismic_um_s: opt(num),
  event_id: opt(z.string()),
  catalogue: z.string(),
  simulated: z.boolean(),
});
export type Detection = z.infer<typeof detectionSchema>;

const elementSchema = z.object({ sid: z.string(), lon: num, lat: num, elevation_m: num, x_m: num, y_m: num });
export type ArrayElement = z.infer<typeof elementSchema>;

export const arraySchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano: z.string(),
  label: z.string(),
  channel: z.string(),
  seismic: opt(z.string()),
  centre: opt(z.object({ lon: num, lat: num })),
  aperture_m: num,
  elements: z.array(elementSchema),
  missing: z.array(z.string()),
  vent: opt(z.object({ azimuth_deg: num, distance_km: num })),
  processed_to: opt(z.string()),
  error: z.string(),
  simulated: z.boolean(),
  counts_24h: z.object({ explosion: num, degassing: num }),
  last_detection: opt(detectionSchema),
  processing: z.object({
    band_hz: z.tuple([num, num]),
    window_s: num,
    step_s: num,
    min_correlation: num,
    velocity_m_s: z.tuple([num, num]),
    baz_tolerance_deg: num,
  }),
});
export type InfraArray = z.infer<typeof arraySchema>;

export const arraysSchema = z.object({
  volcanoes: z.array(z.object({ id: z.string(), display_name: z.string(), vent: opt(z.object({ lon: num, lat: num })) })),
  arrays: z.array(arraySchema),
});
export type ArraysResponse = z.infer<typeof arraysSchema>;

export const windowsSchema = z.object({
  array_id: z.string(),
  from: z.string(),
  to: z.string(),
  step_s: num,
  window_s: num,
  t: z.array(num),
  baz_deg: z.array(num),
  velocity_m_s: z.array(num),
  correlation: z.array(num),
  rms_pa: z.array(num),
});
export type Windows = z.infer<typeof windowsSchema>;

export const alarmSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano_id: z.string(),
  kind: z.string(),
  level: z.enum(["watch", "warning"]),
  value: num,
  threshold: num,
  count: num,
  window_min: num,
  array_id: z.string(),
  since: z.string(),
  detail: z.string(),
});
export type Alarm = z.infer<typeof alarmSchema>;

const enc = encodeURIComponent;
const qs = (p: Record<string, string | null | undefined>) => new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => !!e[1])).toString();
const LIVE = 30_000;

export const useArrays = () => useQuery({ queryKey: ["infrasound", "arrays"], queryFn: () => apiFetch(`${INFRASOUND_API}/arrays`, arraysSchema), refetchInterval: LIVE });

export const useWindows = (array: string | null, from: string, to: string) =>
  useQuery({
    queryKey: ["infrasound", "windows", array, from, to],
    queryFn: () => apiFetch(`${INFRASOUND_API}/arrays/${enc(array ?? "")}/windows?${qs({ from, to })}`, windowsSchema),
    enabled: !!array,
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });

export const useDetections = (volcano: string | null, from: string, to: string) =>
  useQuery({
    queryKey: ["infrasound", "detections", volcano, from, to],
    queryFn: () => apiFetch(`${INFRASOUND_API}/detections?${qs({ volcano, from, to })}`, z.object({ detections: z.array(detectionSchema) })).then((r) => r.detections),
    enabled: !!volcano,
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });

export const useAlarms = (volcano: string | null) =>
  useQuery({
    queryKey: ["infrasound", "alarms", volcano],
    queryFn: () => apiFetch(`${INFRASOUND_API}/alarms?${qs({ volcano })}`, z.object({ alarms: z.array(alarmSchema) })).then((r) => r.alarms),
    enabled: !!volcano,
    refetchInterval: LIVE,
  });
