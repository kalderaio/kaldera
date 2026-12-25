/** Located events and station positions for maps and depth sections. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";
import { num } from "./schemas";
import { Volcano } from "./types";

/** A compact located event for maps and sections (GET /v1/hypocenters). */
export const hypocenterSchema = z.object({
  id: z.string(),
  time: z.string(),
  type: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  depth_km: z.number(),
  magnitude: num,
  rms_s: num,
  semi_major_km: num,
  depth_uncertainty_km: num,
  method: z.string().nullish().transform((v) => v ?? ""),
  earth_model: z.string().nullish().transform((v) => v ?? ""),
  evaluation_mode: z.string().nullish().transform((v) => v ?? ""),
  /** When the origin was computed: for a relocated origin, its batch run. */
  created_at: z.string().nullish().transform((v) => v ?? ""),
  preferred: z.boolean().nullish().transform((v) => v ?? null),
});

export type Hypocenter = z.infer<typeof hypocenterSchema>;

export type StationPosition = { network: string; code: string; latitude: number; longitude: number; elevation_m: number };

const inventorySchema = z.object({
  networks: z
    .array(
      z.object({
        code: z.string(),
        stations: z.array(z.object({ code: z.string(), latitude: z.number(), longitude: z.number(), elevation_m: z.number().nullish() })).nullish(),
      }),
    )
    .nullish(),
});

/** Station positions from the inventory, for maps and sections (stations without a position are left out). */
export function useStationPositions() {
  return useQuery({
    queryKey: ["fdsnws", "inventory", "positions"],
    queryFn: () => apiFetch("/api/fdsnws/v1/inventory", inventorySchema),
    select: (d): StationPosition[] =>
      (d.networks ?? []).flatMap((n) =>
        (n.stations ?? [])
          .filter((s) => s.latitude !== 0 || s.longitude !== 0)
          .map((s) => ({ network: n.code, code: s.code, latitude: s.latitude, longitude: s.longitude, elevation_m: s.elevation_m ?? 0 })),
      ),
    staleTime: 10 * 60_000,
  });
}

/** The volcano's summit from its location settings, else the stations' centre at their highest elevation. */
export function summitOf(v: Volcano | null, stations: StationPosition[]): { latitude: number; longitude: number; elevation_m: number } | null {
  const s = v?.location?.summit;
  const lat = s?.latitude ?? s?.lat;
  const lon = s?.longitude ?? s?.lon;
  if (lat != null && lon != null) return { latitude: lat, longitude: lon, elevation_m: s?.elevation_m ?? Math.max(0, ...stations.map((x) => x.elevation_m)) };
  if (!stations.length) return null;
  const n = stations.length;
  return {
    latitude: stations.reduce((a, x) => a + x.latitude, 0) / n,
    longitude: stations.reduce((a, x) => a + x.longitude, 0) / n,
    elevation_m: Math.max(...stations.map((x) => x.elevation_m)),
  };
}

/** `all` asks for every origin of each event (one row per event and method), not only the preferred one. */
export function useHypocenters(q: { volcano: string; catalogue?: string; start: number; end: number; types?: string[]; all?: boolean } | null) {
  return useQuery({
    queryKey: ["events", "hypocenters", q],
    queryFn: () => {
      const p = new URLSearchParams({ volcano: q!.volcano, start: new Date(q!.start).toISOString(), end: new Date(q!.end).toISOString() });
      if (q!.types?.length) p.set("type", q!.types.join(","));
      if (q!.all) p.set("origins", "all");
      withCatalogue(p, q!.catalogue);
      return apiFetch(`${BASE}/hypocenters?${p}`, z.object({ rows: z.array(hypocenterSchema).nullish().transform((v) => v ?? []) }));
    },
    select: (d) => d.rows,
    enabled: !!q?.volcano,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
