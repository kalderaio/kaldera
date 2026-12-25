/** The picker's analysis tools: an analyst's magnitude and focal mechanism saved to the catalogue, and similar events from the similarity service. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { send } from "./events";
import type { CatalogEvent } from "./schemas";

/** Replaces the analyst's amplitudes and magnitudes; the event's version does not change. */
export function reviewMagnitude(id: string, body: unknown): Promise<CatalogEvent> {
  return send("PUT", `${BASE}/events/${encodeURIComponent(id)}/magnitude`, body) as Promise<CatalogEvent>;
}

/** Replaces the analyst's focal mechanism (null clears it); the event's version does not change. */
export function reviewMechanism(id: string, body: unknown): Promise<CatalogEvent> {
  return send("PUT", `${BASE}/events/${encodeURIComponent(id)}/mechanism`, body) as Promise<CatalogEvent>;
}

export const SIMILARITY_BASE = "/api/similarity/v1";

export const similarSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  family: z.string().nullish().transform((v) => v ?? null),
  stations: z.array(z.string()).nullish().transform((v) => v ?? []),
  similar: z
    .array(z.object({ event: z.string(), time: z.string().nullish().transform((v) => v ?? null), cc: z.number(), stations: z.number().nullish().transform((v) => v ?? 0) }))
    .nullish()
    .transform((v) => v ?? []),
});

export type SimilarEvents = z.infer<typeof similarSchema>;

/** The event's best-correlated events; null when the similarity service has not processed it. */
export function useSimilarEvents(id: string | null) {
  return useQuery({
    queryKey: ["similarity", "event", id],
    queryFn: async () => {
      try {
        return await apiFetch(`${SIMILARITY_BASE}/events/${encodeURIComponent(id!)}`, similarSchema);
      } catch (e) {
        if (typeof e === "object" && e && "status" in e && (e as { status: number }).status === 404) return null;
        throw e;
      }
    },
    enabled: !!id,
    staleTime: 60_000,
    retry: false,
  });
}
