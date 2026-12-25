import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";

export const VERSION_STATES = ["skewed", "unreachable", "unknown", "carried", "current"] as const;
export type VersionState = (typeof VERSION_STATES)[number];

const serviceVersionSchema = z.object({
  service: z.string(),
  layer: z.string(),
  release: z.string(),
  commit: z.string(),
  inputs: z.string(),
  details: z.record(z.string(), z.string()).nullish(),
  read_at: z.string().nullish(),
  answered: z.boolean(),
  state: z.enum(VERSION_STATES),
});

export const versionsSchema = z.object({
  at: z.string(),
  release: z.string(),
  services: z.array(serviceVersionSchema).nullish().transform((v) => v ?? []),
});

export type ServiceVersion = z.infer<typeof serviceVersionSchema>;
export type Versions = z.infer<typeof versionsSchema>;

export function useVersions(enabled: boolean) {
  return useQuery({
    queryKey: ["health", "versions"],
    queryFn: () => apiFetch("/api/health/v1/health/versions", versionsSchema),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Services that need a look first (skewed, unreachable, unknown, then carried forward), by name within each state. */
export function sortVersions(services: ServiceVersion[]): ServiceVersion[] {
  return [...services].sort((a, b) => VERSION_STATES.indexOf(a.state) - VERSION_STATES.indexOf(b.state) || a.service.localeCompare(b.service));
}

/** A service differs when it is not seen running the platform release: skewed, not answering or never read. */
export const differs = (s: ServiceVersion) => s.state === "skewed" || s.state === "unreachable" || s.state === "unknown";

export function versionCounts(services: ServiceVersion[]) {
  const by = Object.fromEntries(VERSION_STATES.map((s) => [s, 0])) as Record<VersionState, number>;
  for (const s of services) by[s.state]++;
  return { ...by, total: services.length, onRelease: by.current + by.carried };
}

export function versionStatus(state: VersionState): Freshness {
  return state === "unreachable" ? "stopped" : state === "skewed" ? "late" : state === "unknown" ? "unknown" : "ok";
}

/** The page's verdict: not answering outweighs a different release, which outweighs services never read. */
export function overallStatus(services: ServiceVersion[]): Freshness {
  if (services.length === 0) return "unknown";
  const c = versionCounts(services);
  return c.unreachable > 0 ? "stopped" : c.skewed > 0 ? "late" : c.unknown > 0 ? "unknown" : "ok";
}
