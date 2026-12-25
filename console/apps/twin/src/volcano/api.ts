import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { TWIN_API } from "../api/paths";

const str = () => z.string().nullish().transform((v) => v ?? "");
const num = () => z.number().nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => (v ?? []) as z.infer<T>[]);
const nums = () => list(z.number().nullable());

export const PART_STATUSES = ["ok", "forbidden", "unavailable", "not_configured", "later"] as const;
export type PartStatus = (typeof PART_STATUSES)[number];
const status = z.enum(PART_STATUSES);

const summitSchema = z.object({ lat: z.number(), lon: z.number(), elevation_m: z.number() });
export const volcanoSchema = z.object({
  id: z.string(),
  name: str(),
  display_name: z.string(),
  summit: summitSchema.nullish().transform((v) => v ?? null),
  stations: z.number(),
  level: z.string().nullish().transform((v) => v ?? null),
  level_since: z.string().nullish().transform((v) => v ?? null),
});
export type Volcano = z.infer<typeof volcanoSchema>;

const stationSeries = z.object({ station: z.string(), sid: str(), level: nums(), peak: nums() });
const streamPart = z.object({ status, stations: list(stationSeries) });
const modelMark = z.object({ id: z.string(), name: str(), title: str(), kind: str(), created_at: z.string(), preferred: z.boolean(), depth_km: z.number(), dv_m3_per_yr: z.number() });
export type ModelMark = z.infer<typeof modelMark>;
const levelChange = z.object({ level: z.string(), previous: z.string().nullish(), at: z.string() });

export const stateSchema = z.object({
  volcano: volcanoSchema,
  from: z.string(),
  to: z.string(),
  step: z.enum(["hour", "day"]),
  times: list(z.string()),
  seismicity: z.object({ status, types: list(z.string()), counts: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}), total: list(z.number()), energy_j: list(z.number()) }),
  b_value: z.object({
    status,
    magnitude_type: str(),
    b: num(),
    b_uncertainty: num(),
    mc: num(),
    events: z.number().nullish().transform((v) => v ?? 0),
    reason: str(),
    series: list(z.object({ t: z.string(), b: z.number(), b_uncertainty: z.number(), mc: z.number(), n: z.number() })),
  }),
  rsam: streamPart,
  spectral: streamPart,
  deformation: z.object({
    status,
    stations: list(z.object({ station: z.string(), radial_mm: nums(), up_mm: nums() })),
    radial_rate_mm_yr: nums(),
    models: list(modelMark),
  }),
  alert: z.object({ status, current: z.string().nullish().transform((v) => v ?? null), since: z.string().nullish().transform((v) => v ?? null), levels: list(z.string().nullable()), changes: list(levelChange) }),
  gas: z.object({ status }),
  thermal: z.object({
    status,
    cameras: list(
      z.object({
        sid: z.string(),
        station: str(),
        label: str(),
        enabled: z.boolean().nullish().transform((v) => v ?? true),
        latest_frame_at: z.string().nullish().transform((v) => v ?? null),
        rois: list(
          z.object({
            id: z.string(),
            label: str(),
            kind: str(),
            metric: str(),
            threshold_c: num(),
            latest: z
              .object({ at: z.string(), value_c: z.number(), baseline_c: num(), z: num(), anomalous: z.boolean() })
              .nullish()
              .transform((v) => v ?? null),
            peak_c: nums(),
            anomalies: list(z.number()),
          }),
        ),
      }),
    ),
    hotspots: z
      .object({ radius_km: num(), count_24h: z.number().nullish().transform((v) => v ?? 0), count_7d: z.number().nullish().transform((v) => v ?? 0), last_at: z.string().nullish().transform((v) => v ?? null), peak_vrp_24h_mw: num(), pixels: list(z.number()), vrp_mw: nums() })
      .nullish()
      .transform((v) => v ?? { radius_km: null, count_24h: 0, count_7d: 0, last_at: null, peak_vrp_24h_mw: null, pixels: [], vrp_mw: [] }),
    alarms: list(z.object({ id: z.string(), kind: z.string(), level: z.string(), value: z.number(), threshold: num(), at: z.string(), camera: z.string().nullish(), roi: z.string().nullish(), detail: str() })),
  }),
});
export type VolcanoState = z.infer<typeof stateSchema>;
export type ThermalState = VolcanoState["thermal"];

export const velSchema = z.object({ ve: z.number(), vn: z.number(), vu: z.number(), se: num(), sn: num(), su: num() });
export type Vel = z.infer<typeof velSchema>;
const windowSchema = z.object({ from: z.string(), to: z.string() });

export const sceneSchema = z.object({
  volcano: volcanoSchema,
  at: z.string(),
  live: z.boolean(),
  hypocentre_window: windowSchema,
  velocity_window: windowSchema,
  terrain: z
    .object({ source: z.string(), e0_m: z.number(), n0_m: z.number(), step_m: z.number(), cols: z.number(), rows: z.number(), elevation_m: z.array(z.number().nullable()) })
    .nullish()
    .transform((v) => v ?? null),
  stations: list(
    z.object({
      code: z.string(),
      name: str(),
      e_m: z.number(),
      n_m: z.number(),
      elevation_m: z.number(),
      disciplines: list(z.string()),
      observed: velSchema.nullish().transform((v) => v ?? null),
      modelled: velSchema.nullish().transform((v) => v ?? null),
    }),
  ),
  hidden_stations: z.number().nullish().transform((v) => v ?? 0),
  hypocentres: z.object({
    status,
    total: z.number().nullish().transform((v) => v ?? 0),
    rows: list(z.object({ id: z.string(), time: z.string(), type: str(), e_m: z.number(), n_m: z.number(), elevation_m: z.number(), depth_km: z.number(), magnitude: num() })),
  }),
  deformation: z.object({ status }),
  source: modelMark
    .extend({ e_m: z.number(), n_m: z.number(), elevation_m: z.number(), sigma_e_m: z.number(), sigma_n_m: z.number(), sigma_depth_m: z.number(), window: windowSchema, wrms_mm_yr: z.number(), variance_reduction: z.number() })
    .nullish()
    .transform((v) => v ?? null),
  layers: list(z.object({ id: z.string(), status })),
});
export type Scene = z.infer<typeof sceneSchema>;
export type SceneStation = Scene["stations"][number];
export type SceneHypocentre = Scene["hypocentres"]["rows"][number];
export type SceneSource = NonNullable<Scene["source"]>;

export type SourceInput =
  | { kind: "mogi"; east_km: number; north_km: number; depth_km: number; dv_m3_per_yr: number }
  | { kind: "okada"; east_km: number; north_km: number; depth_km: number; strike_deg: number; dip_deg: number; length_km: number; width_km: number; strike_slip_m_per_yr: number; dip_slip_m_per_yr: number; opening_m_per_yr: number };

const sourceOut = z.object({
  kind: z.enum(["mogi", "okada"]),
  east_km: z.number(),
  north_km: z.number(),
  depth_km: z.number(),
  dv_m3_per_yr: num(),
  strike_deg: num(),
  dip_deg: num(),
  length_km: num(),
  width_km: num(),
  strike_slip_m_per_yr: num(),
  dip_slip_m_per_yr: num(),
  opening_m_per_yr: num(),
});
export type SourceOut = z.infer<typeof sourceOut>;

export const forwardSchema = z.object({
  source: sourceOut,
  window: windowSchema,
  deformation: z.object({ status }),
  stations: list(
    z.object({
      station: z.string(),
      e_m: z.number(),
      n_m: z.number(),
      observed: velSchema.nullish().transform((v) => v ?? null),
      predicted: velSchema,
      residual: velSchema.nullish().transform((v) => v ?? null),
      normalised: num(),
    }),
  ),
  tilt: list(z.object({ station: z.string(), radial_urad_per_yr: z.number() })),
  misfit: z.object({ stations: z.number(), wrms_mm_yr: z.number(), chi2r: z.number(), variance_reduction: z.number() }),
  field: z.object({ e0_m: z.number(), n0_m: z.number(), step_m: z.number(), cols: z.number(), rows: z.number(), up_mm_yr: z.array(z.number()) }),
});
export type ForwardResult = z.infer<typeof forwardSchema>;
export type FitStation = ForwardResult["stations"][number];

export const runSchema = z.object({
  id: z.string(),
  name: str(),
  volcano: z.string(),
  title: z.string(),
  notes: str(),
  result: forwardSchema,
  created_at: z.string(),
  created_by: str(),
  updated_at: z.string(),
});
export type ForwardRun = z.infer<typeof runSchema>;

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export const volcanoKeys = {
  all: ["twin", "volcano"] as const,
  list: ["twin", "volcano", "list"] as const,
  state: (id: string, days: number) => ["twin", "volcano", id, "state", days] as const,
  scene: (id: string, at: string | null, days: number) => ["twin", "volcano", id, "scene", at ?? "live", days] as const,
  forward: (id: string, body: string) => ["twin", "volcano", id, "forward", body] as const,
  runs: (id: string) => ["twin", "volcano", id, "runs"] as const,
};

export const useVolcanoes = () =>
  useQuery({ queryKey: volcanoKeys.list, queryFn: () => apiFetch(`${TWIN_API}/volcanoes`, z.object({ volcanoes: list(volcanoSchema) })).then((r) => r.volcanoes), staleTime: 60_000 });

/** The fused state over the last days: hourly up to a week, daily beyond. Refreshed every five minutes. */
export const useVolcanoState = (id: string, days: number) =>
  useQuery({
    queryKey: volcanoKeys.state(id, days),
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86_400_000);
      return apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/state?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`, stateSchema);
    },
    refetchInterval: 5 * 60_000,
    placeholderData: keepPreviousData,
  });

/** The scene at a time (null is now) with the hypocentres of the days before it. */
export const useScene = (id: string, at: string | null, days: number) =>
  useQuery({
    queryKey: volcanoKeys.scene(id, at, days),
    queryFn: () => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/scene?${new URLSearchParams({ days: String(days), ...(at ? { at } : {}) })}`, sceneSchema),
    placeholderData: keepPreviousData,
    refetchInterval: at ? false : 60_000,
    staleTime: at ? Infinity : 0,
  });

/** A forward model of the source, recomputed as it changes; null pauses it (an invalid form). */
export const useForward = (id: string, source: SourceInput | null) => {
  const body = source ? JSON.stringify({ source }) : "";
  return useQuery({
    queryKey: volcanoKeys.forward(id, body),
    queryFn: () => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/forward`, forwardSchema, send("POST", { source })),
    enabled: source !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
};

export const useRuns = (id: string) =>
  useQuery({ queryKey: volcanoKeys.runs(id), queryFn: () => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/runs`, z.object({ runs: list(runSchema) })).then((r) => r.runs) });

export function useCreateRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { title: string; notes: string; source: SourceInput }) => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/runs`, runSchema, send("POST", b)),
    onSettled: () => qc.invalidateQueries({ queryKey: volcanoKeys.runs(id) }),
  });
}

export function usePatchRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ run, ...b }: { run: string; title?: string; notes?: string }) => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/runs/${enc(run)}`, runSchema, send("PATCH", b)),
    onSettled: () => qc.invalidateQueries({ queryKey: volcanoKeys.runs(id) }),
  });
}

export function useDeleteRun(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (run: string) => apiFetch(`${TWIN_API}/volcanoes/${enc(id)}/runs/${enc(run)}`, z.unknown(), send("DELETE")),
    onSettled: () => qc.invalidateQueries({ queryKey: volcanoKeys.runs(id) }),
  });
}
