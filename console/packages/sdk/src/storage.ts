/**
 * Where the platform keeps its data, from the health service: size, growth per day and capacity of the
 * waveform archive, ClickHouse, segment files, registry files and PostgreSQL. Measured every five minutes.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

const list = <T extends z.ZodTypeAny>(s: T) => z.array(s).nullish().transform((v) => v ?? []);

export const storeSchema = z.object({
  id: z.string(),
  configured: z.boolean(),
  error: z.string().nullish(),
  bytes: z.number(),
  items: z.number(),
  growth_per_day: z.number().nullable(),
  disk: z.object({ name: z.string().nullish(), free: z.number(), total: z.number() }).nullish(),
  by_day: list(z.object({ day: z.string(), bytes: z.number() })),
  parts: list(
    z.object({
      name: z.string(),
      bytes: z.number(),
      items: z.number(),
      uncompressed: z.number().nullish(),
      partitions: z.number().nullish(),
      ttl: z.string().nullish(),
    }),
  ),
});

export const storageSchema = z.object({ at: z.string().nullish(), interval_seconds: z.number(), stores: list(storeSchema) });

export type Storage = z.infer<typeof storageSchema>;
export type Store = z.infer<typeof storeSchema>;
export type StorePart = Store["parts"][number];

export function useStorage() {
  return useQuery({
    queryKey: ["storage"],
    queryFn: () => apiFetch("/api/health/v1/storage", storageSchema),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });
}
