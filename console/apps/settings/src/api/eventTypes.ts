/**
 * The event-type vocabulary, in the events service. Writes are for administrators; after each one the
 * catalogue apps' cached types (["events", "types"], the picker) are refreshed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

export const BASE = "/api/events/v1";

export const eventTypeSchema = z.object({
  code: z.string(),
  name_en: z.string(),
  name_id: z.string().nullish().transform((v) => v ?? ""),
  color: z.string(),
  observation: z.string().nullish().transform((v) => v ?? ""),
  sort: z.number().nullish().transform((v) => v ?? 0),
  active: z.boolean().nullish().transform((v) => v ?? true),
});

export type EventType = z.infer<typeof eventTypeSchema>;

/** Written by the detector for every automatic detection: it cannot be deactivated or deleted. */
export const RESERVED_TYPE = "AUTO";

const changeSchema = z.object({
  seq: z.number(),
  at: z.string(),
  actor: z.string(),
  action: z.string(),
  code: z.string(),
});

export type TypeChange = z.infer<typeof changeSchema>;

export function useTypes() {
  return useQuery({
    queryKey: ["events", "types", "settings"],
    queryFn: async () => (await apiFetch(`${BASE}/event-types`, z.object({ types: z.array(eventTypeSchema) }))).types,
    select: (d) => [...d].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
  });
}

export function useTypeUsage() {
  return useQuery({
    queryKey: ["events", "types", "usage"],
    queryFn: async () => (await apiFetch(`${BASE}/event-types/usage`, z.object({ counts: z.record(z.string(), z.number()) }))).counts,
    staleTime: 60_000,
  });
}

export function useTypeChanges() {
  return useQuery({
    queryKey: ["events", "types", "changes"],
    queryFn: async () => (await apiFetch(`${BASE}/event-types/changes?limit=8`, z.object({ changes: z.array(changeSchema).nullish().transform((v) => v ?? []) }))).changes,
  });
}

export type TypeInput = Omit<EventType, "sort"> & { sort?: number };

/** Create (no `original`) or update a type; reorder; delete. Each refreshes every cached view of the types. */
export function useTypeMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["events", "types"] });
  const save = useMutation({
    mutationFn: ({ input, isNew }: { input: TypeInput; isNew: boolean }) =>
      isNew
        ? apiFetch(`${BASE}/event-types`, eventTypeSchema, { method: "POST", body: JSON.stringify(input) })
        : apiFetch(`${BASE}/event-types/${encodeURIComponent(input.code)}`, eventTypeSchema, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: refresh,
  });
  const reorder = useMutation({
    mutationFn: (codes: string[]) => apiFetch(`${BASE}/event-types/order`, z.unknown(), { method: "PUT", body: JSON.stringify({ codes }) }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (code: string) => apiFetch(`${BASE}/event-types/${encodeURIComponent(code)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: refresh,
  });
  return { save, reorder, remove };
}
