/** First-class picks: the ones no event references yet, for the analyst to pull into an event. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";
import { pickSchema } from "./schemas";

export type PickState = "unassociated" | "associated" | "all";

/** The server takes at most two days per request. */
export const PICKS_MAX_SPAN_MS = 2 * 86_400_000;

export type PicksQuery = { volcano: string; catalogue?: string; start: number; end: number; state?: PickState; sid?: string };

export function picksUrl(q: PicksQuery): string {
  const end = Math.min(q.end, q.start + PICKS_MAX_SPAN_MS);
  const p = new URLSearchParams({ volcano: q.volcano, start: new Date(q.start).toISOString(), end: new Date(end).toISOString(), state: q.state ?? "unassociated" });
  if (q.sid) p.set("sid", q.sid);
  withCatalogue(p, q.catalogue);
  return `${BASE}/picks?${p}`;
}

const picksBody = z.object({ picks: z.array(pickSchema).nullish().transform((v) => v ?? []) });

/** Picks in a window (whole seconds, so a moving view does not refetch on every frame). */
export function usePicks(q: PicksQuery | null) {
  const key = q ? { ...q, start: Math.floor(q.start / 1000) * 1000, end: Math.ceil(q.end / 1000) * 1000 } : null;
  return useQuery({
    queryKey: ["events", "picks", key],
    queryFn: () => apiFetch(picksUrl(key!), picksBody),
    select: (d) => d.picks,
    enabled: !!key && !!key.volcano && key.end > key.start,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
