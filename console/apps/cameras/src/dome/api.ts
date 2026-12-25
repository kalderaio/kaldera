import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const DOME_API = "/api/infrasound/v1";

const num = z.number();
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullish().transform((v) => v ?? null);

const baselineSchema = z.object({ x0: num, y0: num, x1: num, y1: num, search: num });
const roiSchema = z.object({ id: z.string(), name: z.string(), kind: z.enum(["rockfall", "incandescence"]), x: num, y: num, w: num, h: num });
const levelsSchema = z.object({ change: num, min_changed: num, glow: num, min_hot_px: num });

export const cameraSchema = z.object({
  name: z.string(),
  sid: z.string(),
  volcano: z.string(),
  label: z.string(),
  kind: z.enum(["visible", "thermal"]),
  enabled: z.boolean(),
  baseline: opt(baselineSchema),
  sky: z.enum(["bright", "dark"]),
  distance_m: num,
  hfov_deg: num,
  rois: z.array(roiSchema),
  levels: levelsSchema,
  profile_every_min: num,
  link_window_s: num,
  version: num,
  updated_by: z.string(),
  updated_at: opt(z.string()),
  processed_to: opt(z.string()),
  error: z.string(),
  latest_profile: opt(z.object({ time: z.string(), height_m: num, volume_m3: num, quality: num })),
});
export type DomeCamera = z.infer<typeof cameraSchema>;
export type Baseline = z.infer<typeof baselineSchema>;
export type Roi = z.infer<typeof roiSchema>;
export type Levels = z.infer<typeof levelsSchema>;

const streamSchema = z.object({ sid: z.string(), station: z.string(), sensor: z.string().nullish().transform((v) => v ?? ""), format: z.string(), configured: z.boolean() });
export type StillStream = z.infer<typeof streamSchema>;

export const camerasSchema = z.object({ cameras: z.array(cameraSchema), streams: opt(z.array(streamSchema)) });

export const profileSchema = z.object({
  time: z.string(),
  height_m: num,
  area_m2: num,
  volume_m3: num,
  volume_change_m3: num,
  quality: num,
  x_m: z.array(num).optional(),
  h_m: z.array(num).optional(),
});
export type Profile = z.infer<typeof profileSchema>;
export const profilesSchema = z.object({ sid: z.string(), from: z.string(), to: z.string(), reference: opt(z.string()), profiles: z.array(profileSchema) });

export const countsSchema = z.object({
  sid: z.string(),
  bin_s: num,
  t: z.array(num),
  rockfall: z.array(num),
  incandescence: z.array(num),
  linked: z.array(num),
  seismic: opt(z.array(num)),
  seismic_type: z.string(),
});
export type Counts = z.infer<typeof countsSchema>;

export const cameraDetectionSchema = z.object({
  id: z.string(),
  sid: z.string(),
  volcano: z.string(),
  time: z.string(),
  roi_id: z.string(),
  kind: z.enum(["rockfall", "incandescence"]),
  value: num,
  event_id: opt(z.string()),
  event_type: opt(z.string()),
});
export type CameraDetection = z.infer<typeof cameraDetectionSchema>;
export const cameraDetectionsSchema = z.object({ detections: z.array(cameraDetectionSchema) });

/** The settings a PUT carries, without the server's bookkeeping. */
export type CameraBody = Pick<DomeCamera, "volcano" | "label" | "kind" | "enabled" | "baseline" | "sky" | "distance_m" | "hfov_deg" | "rois" | "levels" | "profile_every_min" | "link_window_s">;

const enc = encodeURIComponent;
const LIVE = 60_000;

export const useDomeCameras = () => useQuery({ queryKey: ["dome", "cameras"], queryFn: () => apiFetch(`${DOME_API}/cameras`, camerasSchema), refetchInterval: LIVE });

export const useProfiles = (sid: string | null, from: string, to: string, points: number) =>
  useQuery({
    queryKey: ["dome", "profiles", sid, from, to, points],
    queryFn: () => apiFetch(`${DOME_API}/cameras/${enc(sid ?? "")}/profiles?${new URLSearchParams({ from, to, points: String(points) })}`, profilesSchema),
    enabled: !!sid,
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });

export const useCounts = (sid: string | null, from: string, to: string) =>
  useQuery({
    queryKey: ["dome", "counts", sid, from, to],
    queryFn: () => apiFetch(`${DOME_API}/cameras/${enc(sid ?? "")}/counts?${new URLSearchParams({ from, to })}`, countsSchema),
    enabled: !!sid,
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });

export const useCameraDetections = (sid: string | null, from: string, to: string) =>
  useQuery({
    queryKey: ["dome", "detections", sid, from, to],
    queryFn: () => apiFetch(`${DOME_API}/cameras/${enc(sid ?? "")}/detections?${new URLSearchParams({ from, to })}`, cameraDetectionsSchema).then((r) => r.detections),
    enabled: !!sid,
    refetchInterval: LIVE,
    placeholderData: keepPreviousData,
  });

export function useSaveCamera() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { sid: string; version: number; body: CameraBody }) =>
      apiFetch(`${DOME_API}/cameras/${enc(a.sid)}`, cameraSchema, { method: "PUT", body: JSON.stringify({ version: a.version, ...a.body }) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["dome"] }),
  });
}

export function useDeleteCamera() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { sid: string; version: number }) => apiFetch(`${DOME_API}/cameras/${enc(a.sid)}?version=${a.version}`, z.unknown(), { method: "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["dome"] }),
  });
}
