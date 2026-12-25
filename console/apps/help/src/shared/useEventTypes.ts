/** The catalogue's event types (codes, names, colours, in use or not), live from the events service. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

const typeSchema = z.object({
  code: z.string(),
  name_en: z.string(),
  name_id: z.string().nullish().transform((v) => v ?? ""),
  color: z.string(),
  sort: z.number().nullish().transform((v) => v ?? 0),
  active: z.boolean().nullish().transform((v) => v ?? true),
});

export type LiveType = z.infer<typeof typeSchema>;

export function useEventTypes() {
  return useQuery({
    // Its own key: the picker's ["events", "types"] caches a different shape (a snapshot for offline start).
    queryKey: ["help", "event-types"],
    queryFn: () => apiFetch("/api/events/v1/event-types", z.object({ types: z.array(typeSchema) })),
    select: (d) => [...d.types].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}
