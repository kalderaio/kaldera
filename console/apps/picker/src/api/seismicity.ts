/** Counts and energy per day or hour. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";

export const seismicitySchema = z.object({
  volcano: z.string(),
  timezone: z.string(),
  bin: z.string(),
  bins: z.array(z.string()),
  types: z.array(z.string()),
  counts: z.record(z.string(), z.array(z.number())),
  energy_j: z.record(z.string(), z.array(z.number())),
  total: z.object({ counts: z.array(z.number()), energy_j: z.array(z.number()) }),
  /** The largest event in the window and filters. */
  largest: z.object({ id: z.string(), time: z.string(), type: z.string(), magnitude: z.number(), magnitude_type: z.string() }).nullish().transform((v) => v ?? null),
  awaiting_review: z.number().nullish().transform((v) => v ?? 0),
});

export type Seismicity = z.infer<typeof seismicitySchema>;

export type SeismicityQuery = { volcano: string; catalogue?: string; start: number; end: number; bin: "day" | "hour"; types?: string[]; statuses?: string[]; mode?: string };

export function useSeismicity(q: SeismicityQuery | null) {
  return useQuery({
    queryKey: ["events", "seismicity", q],
    queryFn: () => {
      const p = new URLSearchParams({ volcano: q!.volcano, start: new Date(q!.start).toISOString(), end: new Date(q!.end).toISOString(), bin: q!.bin });
      if (q!.types?.length) p.set("type", q!.types.join(","));
      if (q!.statuses?.length) p.set("status", q!.statuses.join(","));
      if (q!.mode) p.set("mode", q!.mode);
      withCatalogue(p, q!.catalogue);
      return apiFetch(`${BASE}/seismicity?${p}`, seismicitySchema);
    },
    enabled: !!q?.volcano,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
