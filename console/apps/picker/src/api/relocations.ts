/** Relocation runs on the catalogue (queued here, worked by the locator), and the similarity families to select from. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { withCatalogue } from "./catalogues";
import { num, originSchema } from "./schemas";
import { SIMILARITY_BASE } from "./tools";

const str = z.string().nullish().transform((v) => v ?? "");

export const RUN_STATUSES = ["queued", "running", "done", "failed", "accepted", "discarded"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const OPEN_STATUSES: RunStatus[] = ["queued", "running"];

export const selectionSchema = z.object({
  kind: z.enum(["lasso", "range", "family", "list"]),
  label: str,
  family: str,
  start: z.string().nullish(),
  end: z.string().nullish(),
  polygon: z.array(z.tuple([z.number(), z.number()])).nullish().transform((v) => v ?? []),
});
export type RunSelection = z.infer<typeof selectionSchema>;

export const runOptionsSchema = z.object({ cc: z.boolean(), max_pair_km: z.number(), model: str });
export type RunOptions = z.infer<typeof runOptionsSchema>;

const pointSchema = z.object({ time: z.string(), latitude: z.number(), longitude: z.number(), depth_km: z.number(), method: str });

export const relocatedSchema = z.object({
  event_id: z.string(),
  based_on_version: z.number(),
  before: pointSchema.nullish().transform((v) => v ?? null),
  origin: originSchema.nullish().transform((v) => v ?? null),
  cluster: num,
  diff_times: num,
  rms_p_s: num,
  rms_s_s: num,
  skipped: str,
});
export type RelocatedEvent = z.infer<typeof relocatedSchema>;

export const runSchema = z.object({
  name: str,
  id: z.string(),
  catalogue: z.string(),
  volcano: z.string(),
  status: z.enum(RUN_STATUSES),
  options: runOptionsSchema,
  selection: selectionSchema,
  event_count: z.number(),
  event_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
  stage: str,
  progress_done: z.number(),
  progress_total: z.number(),
  summary: z
    .object({ events: z.number(), pairs: z.number(), catalogue_dt: z.number(), cc_dt: z.number(), clusters: z.number(), relocated: z.number(), method: str })
    .nullish()
    .transform((v) => v ?? null),
  results: z.array(relocatedSchema).nullish().transform((v) => v ?? []),
  error: str,
  created_by: str,
  created_at: z.string(),
  updated_at: z.string(),
  decided_by: str,
  decided_at: z.string().nullish().transform((v) => v ?? null),
  accepted: z
    .object({ written: z.number(), skipped: z.array(z.object({ event_id: z.string(), reason: z.string() })).nullish().transform((v) => v ?? []) })
    .nullish()
    .transform((v) => v ?? null),
});
export type RelocationRun = z.infer<typeof runSchema>;

const isOpen = (r: RelocationRun) => OPEN_STATUSES.includes(r.status);

export function useRelocationRuns(volcano: string | null, catalogue: string) {
  return useQuery({
    queryKey: ["events", "relocations", catalogue, volcano],
    queryFn: () => {
      const p = new URLSearchParams({ volcano: volcano! });
      withCatalogue(p, catalogue);
      return apiFetch(`${BASE}/relocations?${p}`, z.object({ runs: z.array(runSchema) }));
    },
    select: (d) => d.runs,
    enabled: !!volcano,
    refetchInterval: (q) => ((q.state.data?.runs ?? []).some(isOpen) ? 3000 : false),
  });
}

export function useRelocationRun(id: string | null) {
  return useQuery({
    queryKey: ["events", "relocation", id],
    queryFn: () => apiFetch(`${BASE}/relocations/${encodeURIComponent(id!)}`, runSchema),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data && isOpen(q.state.data) ? 2000 : false),
  });
}

export type RunRequest = { catalogue: string; volcano: string; events: string[]; options: RunOptions; selection: RunSelection };

export function startRelocation(body: RunRequest): Promise<RelocationRun> {
  return apiFetch(`${BASE}/relocations`, runSchema, { method: "POST", body: JSON.stringify(body) });
}

export function decideRelocation(id: string, action: "accept" | "discard"): Promise<RelocationRun> {
  return apiFetch(`${BASE}/relocations/${encodeURIComponent(id)}/${action}`, runSchema, { method: "POST" });
}

const familySchema = z.object({
  id: z.string(),
  label: str,
  size: num,
  first: z.string().nullish(),
  last: z.string().nullish(),
  members: z.array(z.object({ id: z.string() })).nullish().transform((v) => v ?? []),
});
export type SimilarityFamily = z.infer<typeof familySchema>;

/** The volcano's live similarity families in a window; empty when the similarity service is not there. */
export function useFamilies(volcano: string | null, start: number, end: number, enabled: boolean) {
  return useQuery({
    queryKey: ["similarity", "families", volcano, start, end],
    queryFn: async () => {
      const p = new URLSearchParams({ volcano: volcano!, start: new Date(start).toISOString(), end: new Date(end).toISOString() });
      try {
        return (await apiFetch(`${SIMILARITY_BASE}/families?${p}`, z.object({ families: z.array(familySchema).nullish().transform((v) => v ?? []) }))).families;
      } catch (e) {
        if (typeof e === "object" && e && "status" in e && [403, 404, 502, 503].includes((e as { status: number }).status)) return [];
        throw e;
      }
    },
    enabled: !!volcano && enabled,
    staleTime: 60_000,
    retry: false,
  });
}
