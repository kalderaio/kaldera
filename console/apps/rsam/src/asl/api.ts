import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const ASL_API = "/api/asl/v1";
export const READ = "asl.sources.read";
export const CALIBRATE = "asl.calibrations.run";
export const SETTINGS_UPDATE = "events.settings.update";

const n = z.number().nullish().transform((v) => v ?? null);
const s = z.string().nullish().transform((v) => v ?? "");
const qs = (p: Record<string, string | number | boolean | null | undefined>) =>
  new URLSearchParams(Object.entries(p).filter((e): e is [string, string | number | boolean] => e[1] !== null && e[1] !== undefined && e[1] !== "").map(([k, v]) => [k, String(v)])).toString();

const summitSchema = z.object({ lat: z.number(), lon: z.number(), elevation_m: z.number().catch(0) });

export const settingsSchema = z.object({
  enabled: z.boolean(),
  stations: z.array(z.string()),
  band_hz: z.tuple([z.number(), z.number()]),
  window_s: z.number(),
  step_s: z.number(),
  wave: z.enum(["surface", "body"]),
  q: z.number(),
  speed_km_s: z.number(),
  grid: z.object({ half_width_km: z.number(), spacing_m: z.number(), side: z.number() }),
  min_stations: z.number(),
  site_factors: z.record(z.string(), z.number()).catch({}),
  dr: z.object({ enabled: z.boolean(), alarm_cm2: z.number(), alarm_minutes: z.number() }),
});
export type AslSettings = z.infer<typeof settingsSchema>;

export const volcanoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  active: z.boolean(),
  summit: summitSchema.nullish().transform((v) => v ?? null),
  settings: settingsSchema,
  last_location: z.string().nullish().transform((v) => v ?? null),
});
export type Volcano = z.infer<typeof volcanoSchema>;

export const locationSchema = z.object({
  time: z.string(),
  lat: z.number(),
  lon: z.number(),
  e_m: z.number().catch(0),
  n_m: z.number().catch(0),
  elevation_m: z.number().catch(0),
  a0: n,
  misfit: n,
  stations: z.number().catch(0),
  semi_major_m: z.number().catch(0),
  semi_minor_m: z.number().catch(0),
  azimuth_deg: z.number().catch(0),
  at_edge: z.boolean().catch(false),
});
export type Location = z.infer<typeof locationSchema>;

export const gridSchema = z.object({
  volcano: z.string(),
  summit: summitSchema,
  side: z.number(),
  spacing_m: z.number(),
  half_width_m: z.number(),
  terrain: z.enum(["dem", "cone"]),
  elevation_range_m: z.array(z.number()).catch([]),
  stations: z.array(z.object({ code: z.string(), lat: z.number(), lon: z.number(), elevation_m: z.number().catch(0), e_m: z.number(), n_m: z.number(), site_factor: z.number() })),
  model: z.object({ wave: z.string(), spreading: z.number(), q: z.number(), speed_km_s: z.number(), frequency_hz: z.number(), attenuation_per_km: z.number() }),
});
export type Grid = z.infer<typeof gridSchema>;

export const alarmSchema = z.object({ id: z.string(), kind: z.string(), value: z.number(), threshold: z.number(), minutes: z.number(), wave: z.string(), detail: s });
export type Alarm = z.infer<typeof alarmSchema>;

export const summarySchema = z.object({
  volcano: z.string(),
  enabled: z.boolean(),
  dr_enabled: z.boolean(),
  latest: locationSchema.nullish().transform((v) => v ?? null),
  hour: z.object({ windows: z.number(), inside: z.number(), median_misfit: n, max_a0: n }),
  dr: z.array(z.object({ station: z.string(), time: z.string(), body_cm2: n, surface_cm2: n })),
  alarms: z.array(alarmSchema),
});
export type Summary = z.infer<typeof summarySchema>;

export const locationsSchema = z.object({ start: z.string(), end: z.string(), total: z.number(), locations: z.array(locationSchema) });

export const surfaceSchema = z.object({
  time: z.string(),
  side: z.number(),
  spacing_m: z.number(),
  e0_m: z.number(),
  n0_m: z.number(),
  best: n,
  misfit: z.array(z.number().nullable()),
  location: locationSchema,
});
export type Surface = z.infer<typeof surfaceSchema>;

const nums = z.array(z.number().nullable());
export const drSchema = z.object({
  wave: z.enum(["surface", "body"]),
  start: z.string(),
  end: z.string(),
  stations: z.array(z.object({ station: z.string(), t: z.array(z.string()), body_cm2: nums, surface_cm2: nums, distance_m: n, located_share: z.number().catch(0) })),
  network: z.object({ t: z.array(z.string()), body_cm2: nums, surface_cm2: nums }),
});
export type Dr = z.infer<typeof drSchema>;

export const calibrationSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  events: z.number().catch(0),
  params: z.object({ lapse_factor: z.number(), min_lapse_s: z.number(), window_s: z.number() }).partial().catch({}),
  status: z.enum(["queued", "running", "done", "failed"]),
  review: z.enum(["pending", "accepted", "rejected"]),
  created_by: s,
  created_at: s,
  finished_at: z.string().nullish().transform((v) => v ?? null),
  reviewed_by: s,
  reviewed_at: z.string().nullish().transform((v) => v ?? null),
  note: s,
  error: s,
  factors: z.record(z.string(), z.object({ factor: z.number(), scatter_log10: z.number(), events: z.number() })).catch({}),
  previous: z.record(z.string(), z.number()).catch({}),
  per_event: z
    .array(z.object({ id: z.string(), time: z.string().nullish().transform((v) => v ?? null), magnitude: n, lapse_s: z.number().catch(0), amplitudes: z.record(z.string(), z.number()).catch({}), used: z.boolean(), reason: s }))
    .nullish()
    .transform((v) => v ?? []),
});
export type Calibration = z.infer<typeof calibrationSchema>;

const LIVE = 60_000;
const k = (...parts: unknown[]) => ["asl", ...parts] as const;

export const useVolcanoes = () =>
  useQuery({ queryKey: k("volcanoes"), queryFn: () => apiFetch(`${ASL_API}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) })).then((r) => r.volcanoes), staleTime: 60_000 });
export const useGrid = (volcano: string | null) =>
  useQuery({ queryKey: k("grid", volcano), queryFn: () => apiFetch(`${ASL_API}/volcanoes/${encodeURIComponent(volcano!)}/grid`, gridSchema), enabled: !!volcano, staleTime: 10 * 60_000, retry: false });
export const useSummary = (volcano: string | null) =>
  useQuery({ queryKey: k("summary", volcano), queryFn: () => apiFetch(`${ASL_API}/summary?${qs({ volcano })}`, summarySchema), enabled: !!volcano, refetchInterval: LIVE });
export const useLocations = (volcano: string | null, start: string, end: string, edge: boolean) =>
  useQuery({
    queryKey: k("locations", volcano, start, end, edge),
    queryFn: () => apiFetch(`${ASL_API}/locations?${qs({ volcano, start, end, edge })}`, locationsSchema),
    enabled: !!volcano,
    placeholderData: keepPreviousData,
    refetchInterval: LIVE,
  });
export const useSurface = (volcano: string | null, time: string | null) =>
  useQuery({ queryKey: k("surface", volcano, time), queryFn: () => apiFetch(`${ASL_API}/surface?${qs({ volcano, time })}`, surfaceSchema), enabled: !!volcano && !!time, placeholderData: keepPreviousData, retry: false });
export const useDr = (volcano: string | null, start: string, end: string) =>
  useQuery({ queryKey: k("dr", volcano, start, end), queryFn: () => apiFetch(`${ASL_API}/dr?${qs({ volcano, start, end })}`, drSchema), enabled: !!volcano, placeholderData: keepPreviousData, refetchInterval: LIVE });
export const useCalibrations = (volcano: string | null) =>
  useQuery({
    queryKey: k("calibrations", volcano),
    queryFn: () => apiFetch(`${ASL_API}/calibrations?${qs({ volcano })}`, z.object({ calibrations: z.array(calibrationSchema) })).then((r) => r.calibrations),
    enabled: !!volcano,
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "queued" || c.status === "running") ? 3_000 : LIVE),
  });
export const useCalibration = (id: string | null) =>
  useQuery({
    queryKey: k("calibration", id),
    queryFn: () => apiFetch(`${ASL_API}/calibrations/${encodeURIComponent(id!)}`, calibrationSchema),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "queued" || q.state.data.status === "running") ? 3_000 : false),
  });

/** The volcano's located events, for choosing calibration events. */
export const hypocenterSchema = z.object({ id: z.string(), time: z.string(), type: z.string(), latitude: z.number(), longitude: z.number(), depth_km: z.number(), magnitude: n });
export type Hypocenter = z.infer<typeof hypocenterSchema>;
export const useHypocenters = (volcano: string | null, start: string, end: string) =>
  useQuery({
    queryKey: ["events", "hypocenters", { volcano, start, end, asl: true }],
    queryFn: () => apiFetch(`/api/events/v1/hypocenters?${qs({ volcano, start, end })}`, z.object({ rows: z.array(hypocenterSchema).nullish().transform((v) => v ?? []) })).then((r) => r.rows),
    enabled: !!volcano,
    staleTime: 60_000,
  });

/** Lahar rivers ([lon, lat] channels) and observation posts around the volcano, for the map. */
const riverSchema = z.object({ id: z.string(), display_name: z.string(), channel: z.array(z.tuple([z.number(), z.number()])).nullish().transform((v) => v ?? []) });
export type River = z.infer<typeof riverSchema>;
export const useRivers = (volcano: string | null, enabled: boolean) =>
  useQuery({
    queryKey: ["lahar", "rivers", volcano],
    queryFn: () => apiFetch(`/api/lahar/v1/rivers?${qs({ volcano })}`, z.object({ rivers: z.array(riverSchema.passthrough()) })).then((r) => r.rivers),
    enabled: !!volcano && enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
const postSchema = z.object({ id: z.string(), volcano: z.string(), display_name: z.string(), lat: z.number(), lon: z.number(), active: z.boolean().catch(true) });
export type Post = z.infer<typeof postSchema>;
export const usePosts = (volcano: string | null, enabled: boolean) =>
  useQuery({
    queryKey: ["obslog", "posts", volcano ?? ""],
    queryFn: () => apiFetch(`/api/obslog/v1/posts?${qs({ volcano })}`, z.object({ posts: z.array(postSchema.passthrough()) })).then((r) => r.posts),
    enabled: !!volcano && enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });

const send = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export function useRunCalibration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { volcano: string; events: string[]; lapse_factor: number; min_lapse_s: number; window_s: number }) => apiFetch(`${ASL_API}/calibrations`, calibrationSchema, send("POST", body)),
    onSettled: () => qc.invalidateQueries({ queryKey: ["asl"] }),
  });
}

const settingsDoc = z.object({ version: z.number(), doc: z.record(z.string(), z.unknown()).nullish().transform((v) => v ?? {}) });

/**
 * Accepting writes the factors into the volcano's settings in the events service (on top of the version read), then
 * records the decision; rejecting only records it.
 */
export function useReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ cal, decision, note }: { cal: Calibration; decision: "accepted" | "rejected"; note: string }) => {
      if (decision === "accepted") {
        const url = `/api/events/v1/settings/${encodeURIComponent(cal.volcano)}`;
        const cur = await apiFetch(url, settingsDoc);
        const asl = (cur.doc.asl ?? {}) as Record<string, unknown>;
        const factors = Object.fromEntries(Object.entries(cal.factors).map(([st, f]) => [st, Math.round(f.factor * 1000) / 1000]));
        await apiFetch(url, z.unknown(), send("PUT", { version: cur.version, doc: { ...cur.doc, asl: { ...asl, site_factors: factors } }, note: `ASL site factors from calibration ${cal.id}` }));
      }
      return apiFetch(`${ASL_API}/calibrations/${encodeURIComponent(cal.id)}/review`, calibrationSchema, send("POST", { decision, note }));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["asl"] });
      void qc.invalidateQueries({ queryKey: ["events", "settings"] });
    },
  });
}
