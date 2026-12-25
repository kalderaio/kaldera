/**
 * Kafka as a whole, from the health service: topics with their write rate, consumer groups with how far
 * behind they are. The health service samples the cluster every 15 seconds and keeps 30 minutes of history.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

const list = <T extends z.ZodTypeAny>(s: T) => z.array(s).nullish().transform((v) => v ?? []);
const point = z.object({ at: z.string(), v: z.number() });

export const streamTopicSchema = z.object({
  name: z.string(),
  partitions: z.number(),
  replication_factor: z.number(),
  under_replicated: z.number(),
  offline: z.number(),
  retention_ms: z.number(),
  retention_bytes: z.number(),
  cleanup_policy: z.string(),
  retained: z.number(),
  written: z.number(),
  rate: z.number().nullable(),
  series: list(point),
});

export const consumerTopicSchema = z.object({
  topic: z.string(),
  lag: z.number(),
  lag_seconds: z.number().nullable(),
  rate: z.number().nullable(),
  uncommitted: z.number(),
  expired: z.number().nullish().transform((v) => v ?? 0),
  series: list(point),
});

export const consumerGroupSchema = z.object({
  id: z.string(),
  state: z.string(),
  members: z.number(),
  topics: list(consumerTopicSchema),
});

export const eventStreamsSchema = z.object({
  configured: z.boolean(),
  at: z.string().nullish(),
  checked_at: z.string().nullish(),
  error: z.string().nullish(),
  interval_seconds: z.number(),
  brokers: list(z.object({ id: z.number(), host: z.string(), rack: z.string().nullish(), controller: z.boolean() })),
  topics: list(streamTopicSchema),
  groups: list(consumerGroupSchema),
});

export type EventStreams = z.infer<typeof eventStreamsSchema>;
export type StreamTopic = z.infer<typeof streamTopicSchema>;
export type ConsumerGroup = z.infer<typeof consumerGroupSchema>;
export type ConsumerTopic = z.infer<typeof consumerTopicSchema>;

export function useEventStreams() {
  return useQuery({
    queryKey: ["event-streams"],
    queryFn: () => apiFetch("/api/health/v1/streams", eventStreamsSchema),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  });
}
