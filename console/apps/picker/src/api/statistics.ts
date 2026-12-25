/** Catalogue statistics (frequency–magnitude, b-value, strain release), and every event of a range for client-side analysis. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";
import { eventsUrl, type EventQuery } from "./events";
import { eventSchema, num, type CatalogEvent } from "./schemas";

export const statisticsSchema = z.object({
  volcano: z.string(),
  magnitude_type: z.string(),
  count: z.number(),
  fmd: z.object({
    bins: z.array(z.number()).nullish().transform((v) => v ?? []),
    counts: z.array(z.number()).nullish().transform((v) => v ?? []),
    cumulative: z.array(z.number()).nullish().transform((v) => v ?? []),
  }),
  mc: num,
  b: num,
  b_uncertainty: num,
  a: num,
  n_above_mc: z.number().nullish().transform((v) => v ?? 0),
  reason: z.string().nullish().transform((v) => v ?? ""),
  b_series: z
    .array(z.object({ end: z.string(), b: z.number(), b_uncertainty: z.number(), mc: z.number(), n: z.number() }))
    .nullish()
    .transform((v) => v ?? []),
  energy: z
    .object({
      times: z.array(z.string()).nullish().transform((v) => v ?? []),
      cumulative_j: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}),
      cumulative_benioff: z.record(z.string(), z.array(z.number())).nullish().transform((v) => v ?? {}),
    })
    .nullish()
    .transform((v) => v ?? { times: [], cumulative_j: {}, cumulative_benioff: {} }),
});

export type Statistics = z.infer<typeof statisticsSchema>;

export type StatisticsQuery = { volcano: string; catalogue?: string; start: number; end: number; types?: string[]; magnitudeType?: string; window?: number; step?: number };

export function statisticsUrl(q: StatisticsQuery): string {
  const p = new URLSearchParams({ volcano: q.volcano, start: new Date(q.start).toISOString(), end: new Date(q.end).toISOString() });
  if (q.types?.length) p.set("type", q.types.join(","));
  if (q.magnitudeType) p.set("magnitude_type", q.magnitudeType);
  if (q.window) p.set("window", String(q.window));
  if (q.step) p.set("step", String(q.step));
  withCatalogue(p, q.catalogue);
  return `${BASE}/seismicity/statistics?${p}`;
}

export function useStatistics(q: StatisticsQuery | null) {
  return useQuery({
    queryKey: ["events", "statistics", q],
    queryFn: () => apiFetch(statisticsUrl(q!), statisticsSchema),
    enabled: !!q?.volcano,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

const pageBody = z.object({ events: z.array(eventSchema).nullish().transform((v) => v ?? []), next: z.string().nullish() });

/** Every event matching the query, following the list's cursor page by page, up to `max`. */
export async function fetchAllEvents(q: EventQuery, max = 20_000): Promise<{ events: CatalogEvent[]; truncated: boolean }> {
  const out: CatalogEvent[] = [];
  let before = "";
  for (;;) {
    const url = eventsUrl({ ...q, limit: q.limit ?? 2000, offset: undefined, total: undefined }) + (before ? `&before=${encodeURIComponent(before)}` : "");
    const page = await apiFetch(url, pageBody);
    out.push(...page.events);
    if (!page.next || page.events.length === 0) return { events: out, truncated: false };
    if (out.length >= max) return { events: out, truncated: true };
    before = page.next;
  }
}

export function useAllEvents(q: EventQuery | null) {
  return useQuery({
    queryKey: ["events", "all", q],
    queryFn: () => fetchAllEvents(q!),
    enabled: !!q?.volcano,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}
