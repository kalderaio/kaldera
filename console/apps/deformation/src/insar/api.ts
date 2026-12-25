import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, usePlatformPermissions } from "@openkaldera/sdk";

/** InSAR datasets live in the thermal service (metadata in its database, rasters in its object store). */
export const INSAR_API = "/api/thermal/v1/insar";

const num = z.number();
const opt = z.number().nullable();
const enc = encodeURIComponent;

export const INSAR_KINDS = ["displacement", "velocity", "interferogram", "coherence"] as const;
export const INSAR_UNITS = ["mm", "cm", "m", "rad", "mm/yr"] as const;

export const epochSchema = z.object({ idx: num, primary_date: z.string().nullable(), date: z.string(), min: opt, max: opt, p02: opt, p98: opt, valid: num });
export const datasetSchema = z.object({
  name: z.string(),
  id: z.string(),
  volcano_id: z.string(),
  title: z.string(),
  kind: z.enum(INSAR_KINDS),
  unit: z.string(),
  direction: z.string(),
  heading_deg: opt,
  incidence_deg: opt,
  bbox: z.tuple([num, num, num, num]),
  width: num,
  height: num,
  grid_width: num,
  grid_height: num,
  notes: z.string(),
  filename: z.string(),
  created_by: z.string(),
  created_at: z.string(),
  epochs: z.array(epochSchema),
});
export type Dataset = z.infer<typeof datasetSchema>;
export type Epoch = z.infer<typeof epochSchema>;

export const gridSchema = z.object({ width: num, height: num, bbox: z.tuple([num, num, num, num]), unit: z.string(), values: z.array(opt) });
export type Grid = z.infer<typeof gridSchema>;
export const profileSchema = z.object({ distance_km: z.array(num), lon: z.array(num), lat: z.array(num), values: z.array(z.array(opt)), dates: z.array(z.string()), unit: z.string() });
export type Profile = z.infer<typeof profileSchema>;
export const pointSchema = z.object({
  lon: num,
  lat: num,
  inside: z.boolean(),
  unit: z.string(),
  points: z.array(z.object({ date: z.string(), primary_date: z.string().nullable(), value: opt })),
});
export type PointSeries = z.infer<typeof pointSchema>;

export const INSAR_PERMISSIONS = ["thermal.data.read", "thermal.insar.import"] as const;
export const useInsarPermissions = () => usePlatformPermissions(INSAR_PERMISSIONS);

const k = (...p: unknown[]) => ["insar", ...p] as const;
export type LonLat = [number, number];

export const useDatasets = (volcano: string, enabled: boolean) =>
  useQuery({ queryKey: k("datasets", volcano), queryFn: () => apiFetch(`${INSAR_API}/datasets?${new URLSearchParams({ volcano })}`, z.object({ datasets: z.array(datasetSchema) })).then((r) => r.datasets), enabled: enabled && !!volcano });

/** Every epoch's grid; the slider moves between them without waiting. */
export const useGrids = (d: Dataset | null) =>
  useQueries({
    queries: (d?.epochs ?? []).map((e) => ({
      queryKey: k("grid", d!.id, e.idx),
      queryFn: () => apiFetch(`${INSAR_API}/datasets/${enc(d!.id)}/epochs/${e.idx}/grid`, gridSchema),
      staleTime: Infinity,
    })),
  });

export const useProfile = (d: Dataset | null, a: LonLat | null, b: LonLat | null) =>
  useQuery({
    queryKey: k("profile", d?.id, a, b),
    queryFn: () => apiFetch(`${INSAR_API}/datasets/${enc(d!.id)}/profile?${new URLSearchParams({ from: a!.join(","), to: b!.join(","), n: "160" })}`, profileSchema),
    enabled: !!d && !!a && !!b,
    placeholderData: keepPreviousData,
  });

export const usePoint = (d: Dataset | null, p: LonLat | null) =>
  useQuery({
    queryKey: k("point", d?.id, p),
    queryFn: () => apiFetch(`${INSAR_API}/datasets/${enc(d!.id)}/point?${new URLSearchParams({ lon: String(p![0]), lat: String(p![1]) })}`, pointSchema),
    enabled: !!d && !!p,
    placeholderData: keepPreviousData,
  });

export type ImportMeta = { volcano: string; title: string; kind: string; unit: string; direction: string; heading_deg: string; incidence_deg: string; date: string; notes: string };

export function useImportInsar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, meta }: { file: File; meta: ImportMeta }) => {
      const q = new URLSearchParams(Object.entries({ ...meta, filename: file.name }).filter(([, v]) => v !== ""));
      return apiFetch(`${INSAR_API}/import?${q}`, datasetSchema, { method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["insar"] }),
  });
}

export function useDeleteDataset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${INSAR_API}/datasets/${enc(id)}`, z.unknown(), { method: "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["insar"] }),
  });
}

/** Unit vector from the ground to the satellite (east, north, up) for a right-looking radar. */
export function losVector(headingDeg: number, incidenceDeg: number): [number, number, number] {
  const h = (headingDeg * Math.PI) / 180;
  const i = (incidenceDeg * Math.PI) / 180;
  return [-Math.sin(i) * Math.cos(h), Math.sin(i) * Math.sin(h), Math.cos(i)];
}

/** Millimetres of a value in a unit, for comparing with GNSS; null when the unit is not a length. */
export const toMm = (unit: string) => ({ mm: 1, cm: 10, m: 1000 } as Record<string, number>)[unit] ?? null;
