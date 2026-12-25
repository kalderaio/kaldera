/** The volcanoes as the events service's configuration defines them (read-only here). */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./eventTypes";

const num = z.number().nullish();

const ruleSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  types: z.array(z.string()).nullish().transform((v) => v ?? []),
  measure: z.string(),
  window_s: z.number(),
  threshold: z.number(),
  severity: z.string(),
});

export const volcanoSchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  display_name: z.string(),
  timezone: z.string(),
  magnitude: z.object({ streams: z.array(z.string()).nullish().transform((v) => v ?? []) }).passthrough().nullish(),
  location: z
    .object({
      summit: z.object({ lat: num, lon: num, elevation_m: num }).nullish(),
      vp_km_s: num,
      vp_vs: num,
      radius_km: num,
      max_depth_km: num,
    })
    .passthrough()
    .nullish(),
  alerts: z.object({ rules: z.array(ruleSchema).nullish().transform((v) => v ?? []) }).passthrough().nullish(),
});

export type Volcano = z.infer<typeof volcanoSchema>;
export type AlertRule = z.infer<typeof ruleSchema>;

export function useVolcanoList() {
  return useQuery({
    queryKey: ["events", "volcanoes", "settings"],
    queryFn: async () => (await apiFetch(`${BASE}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) }))).volcanoes,
  });
}
