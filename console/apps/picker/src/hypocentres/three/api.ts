/** The ground around the volcano, from the twin's elevation tiles. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

const terrainSchema = z.object({
  origin: z.object({ lat: z.number(), lon: z.number(), elevation_m: z.number() }),
  terrain: z
    .object({ e0_m: z.number(), n0_m: z.number(), step_m: z.number(), cols: z.number(), rows: z.number(), elevation_m: z.array(z.number().nullable()) })
    .nullish()
    .transform((v) => v ?? null),
});

/** Points along a side: about 100 m apart over a volcano's network. */
const COLS = 201;

/** The ground within `halfKm` of the summit; `terrain` is null where the deployment has no elevation tiles. */
export function useTerrain(volcano: string, halfKm: number) {
  const half = Math.min(30, halfKm);
  return useQuery({
    queryKey: ["twin", "volcano", volcano, "terrain", half],
    queryFn: () => apiFetch(`/api/twin/v1/volcanoes/${encodeURIComponent(volcano)}/terrain?half_km=${half}&cols=${COLS}`, terrainSchema),
    staleTime: Infinity,
    retry: false,
  });
}
