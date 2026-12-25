import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";
import { stationRowSchema } from "./schemas";

const FLEET = "/api/fleet/v1";

const str = () => z.string().nullish().transform((v) => v ?? "");
const num = () => z.number().nullish().transform((v) => v ?? 0);
const bool = () => z.boolean().nullish().transform((v) => v ?? false);
const when = () => z.string().nullish().transform((v) => v ?? null);

/** The flavor of the agent built from this repository; a custom agent with its own drivers has its own. */
export const STANDARD_FLAVOR = "standard";
const flavor = () => z.string().nullish().transform((v) => v || STANDARD_FLAVOR);

export const releaseSchema = z.object({
  /** The release's full resource name. */
  name: str(),
  flavor: flavor(),
  version: z.string(),
  platform: z.string(),
  sha256: str(),
  size: num(),
  signature: str(),
  url: str(),
  uploaded_at: when(),
  uploaded_by: str(),
});
export type Release = z.infer<typeof releaseSchema>;

export const RING_STATES = ["pending", "updating", "soaking", "passed", "failed"] as const;
export type RingState = (typeof RING_STATES)[number];

export const ringSchema = z.object({
  name: z.string(),
  stations: z.array(z.string()).nullish().transform((v) => v ?? []),
  state: z.enum(RING_STATES),
  started_at: when(),
  passed_at: when(),
});
export type Ring = z.infer<typeof ringSchema>;

export const rolloutStationSchema = z.object({
  station_id: z.string(),
  ring: num(),
  platform: str(),
  from_version: str(),
  version: str(),
  update_state: str(),
  online: bool(),
  healthy: bool(),
  passed: bool(),
  detail: str(),
});
export type RolloutStation = z.infer<typeof rolloutStationSchema>;

export const ROLLOUT_STATES = ["running", "paused", "halted", "completed", "aborted"] as const;
export type RolloutState = (typeof ROLLOUT_STATES)[number];

export const rolloutSchema = z.object({
  name: str(),
  id: z.string(),
  /** Empty for the agent itself. */
  program: str(),
  /** The agent flavor an agent rollout updates. */
  flavor: flavor(),
  version: z.string(),
  state: z.enum(ROLLOUT_STATES),
  halt_reason: str(),
  soak_minutes: num(),
  timeout_minutes: num(),
  rings: z.array(ringSchema).nullish().transform((v) => v ?? []),
  stations: z.array(rolloutStationSchema).nullish().transform((v) => v ?? []),
  created_at: when(),
  created_by: str(),
  updated_at: when(),
});
export type Rollout = z.infer<typeof rolloutSchema>;

export const releasesResponseSchema = z.object({ releases: z.array(releaseSchema).nullish().transform((v) => v ?? []) });
export const rolloutsResponseSchema = z.object({ rollouts: z.array(rolloutSchema).nullish().transform((v) => v ?? []) });

/** A rollout that still holds the fleet: one runs at a time, and a halted one can be resumed. */
export const isActiveRollout = (r: Pick<Rollout, "state">) => r.state === "running" || r.state === "paused" || r.state === "halted";

const fleetKeys = {
  all: ["fleet"] as const,
  releases: ["fleet", "releases"] as const,
  rollouts: ["fleet", "rollouts"] as const,
  rollout: (id: string) => ["fleet", "rollouts", id] as const,
  programs: ["fleet", "programs"] as const,
};

export function useReleases() {
  return useQuery({ queryKey: fleetKeys.releases, queryFn: () => apiFetch(`${FLEET}/releases`, releasesResponseSchema).then((r) => r.releases) });
}

/** Refreshes every 10 s while a rollout is in progress. */
export function useRollouts() {
  return useQuery({
    queryKey: fleetKeys.rollouts,
    queryFn: () => apiFetch(`${FLEET}/rollouts`, rolloutsResponseSchema).then((r) => r.rollouts),
    refetchInterval: (q) => (q.state.data?.some(isActiveRollout) ? 10_000 : false),
  });
}

export function useRollout(id: string) {
  return useQuery({
    queryKey: fleetKeys.rollout(id),
    queryFn: () => apiFetch(`${FLEET}/rollouts/${encodeURIComponent(id)}`, rolloutSchema),
    enabled: id !== "",
    refetchInterval: (q) => (q.state.data && isActiveRollout(q.state.data) ? 10_000 : false),
  });
}

export type RolloutRequest = {
  /** Omitted for the agent; a program rollout's scope defaults to the stations the program is assigned to. */
  program?: string;
  /** For an agent rollout: only stations running this flavor take part (default standard). */
  flavor?: string;
  version: string;
  stations?: string[];
  canary?: string[];
  waves?: number[];
  soak_minutes?: number;
  timeout_minutes?: number;
};

export function useStartRollout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: RolloutRequest) => apiFetch(`${FLEET}/rollouts`, rolloutSchema, { method: "POST", body: JSON.stringify(req) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: fleetKeys.all }),
  });
}

export type RolloutAction = "pause" | "resume" | "abort";

export function useRolloutAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: RolloutAction }) =>
      apiFetch(`${FLEET}/rollouts/${encodeURIComponent(id)}/${action}`, rolloutSchema, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: fleetKeys.all }),
  });
}

export function useDeleteRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ flavor, version, platform }: { flavor: string; version: string; platform: string }) =>
      apiFetch(`${FLEET}/releases/${encodeURIComponent(flavor)}/${encodeURIComponent(version)}/${encodeURIComponent(platform)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: fleetKeys.releases }),
  });
}

/** One signed program bundle for one platform ("any" for an interpreted program); command is from its manifest. */
export const programReleaseSchema = z.object({
  name: str(),
  /** The program's id. */
  program: z.string(),
  version: z.string(),
  platform: z.string(),
  sha256: str(),
  size: num(),
  signature: str(),
  url: str(),
  command: z.array(z.string()).nullish().transform((v) => v ?? []),
  uploaded_at: when(),
  uploaded_by: str(),
});
export type ProgramRelease = z.infer<typeof programReleaseSchema>;

export const programSchema = z.object({
  name: str(),
  /** The program's name in releases and desired states. */
  id: z.string(),
  releases: z.array(programReleaseSchema).nullish().transform((v) => v ?? []),
  /** The stations it is assigned to. */
  stations: z.array(z.string()).nullish().transform((v) => v ?? []),
});
export type Program = z.infer<typeof programSchema>;

const programsResponseSchema = z.object({ programs: z.array(programSchema).nullish().transform((v) => v ?? []) });

export function usePrograms(enabled = true) {
  return useQuery({ enabled, queryKey: fleetKeys.programs, queryFn: () => apiFetch(`${FLEET}/programs`, programsResponseSchema).then((r) => r.programs) });
}

export function useDeleteProgramRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, version, platform }: { name: string; version: string; platform: string }) =>
      apiFetch(`${FLEET}/programs/${encodeURIComponent(name)}/releases/${encodeURIComponent(version)}/${encodeURIComponent(platform)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: fleetKeys.programs }),
  });
}

/** Config keys reach the program as KALDERA_CONFIG_<KEY>. */
export type ProgramAssignment = { station: string; name: string; version: string; config: Record<string, string> };

export function useAssignProgram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ station, name, version, config }: ProgramAssignment) =>
      apiFetch(`${FLEET}/stations/${encodeURIComponent(station)}/programs/${encodeURIComponent(name)}`, z.unknown(), { method: "PUT", body: JSON.stringify({ version, config }) }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: fleetKeys.programs }), qc.invalidateQueries({ queryKey: ["stations", "status"] })]),
  });
}

export function useUnassignProgram() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ station, name }: { station: string; name: string }) =>
      apiFetch(`${FLEET}/stations/${encodeURIComponent(station)}/programs/${encodeURIComponent(name)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: fleetKeys.programs }), qc.invalidateQueries({ queryKey: ["stations", "status"] })]),
  });
}

/** Where a station is with the agent build its desired state names, from its last heartbeat. */
export const agentUpdateSchema = z.object({
  target: str(),
  state: str(),
  detail: str(),
  since: when(),
});
export type AgentUpdate = z.infer<typeof agentUpdateSchema>;

/** One part of the agent (a driver, the buffer, the uplink) as it last reported itself. */
export const componentHealthSchema = z.object({ name: z.string(), ok: z.boolean(), detail: str() });
export type ComponentHealth = z.infer<typeof componentHealthSchema>;

export const PROGRAM_RUN_STATES = ["running", "backoff", "stopped", "absent"] as const;
export const PROGRAM_UPDATE_STATES = ["downloading", "trial", "confirmed", "rolled_back", "refused", "failed"] as const;

/** A program the agent supervises, as its last heartbeat reported it. update is empty once the target is long confirmed. */
export const stationProgramSchema = z.object({
  name: z.string(),
  version: str(),
  target: str(),
  run: str(),
  update: str(),
  restarts: num(),
  detail: str(),
  since: when(),
});
export type StationProgram = z.infer<typeof stationProgramSchema>;

export const fleetStationSchema = stationRowSchema.extend({
  platform: str(),
  flavor: flavor(),
  components: z.array(componentHealthSchema).nullish().transform((v) => v ?? []),
  update: agentUpdateSchema.nullish().transform((v) => v ?? null),
  programs: z.array(stationProgramSchema).nullish().transform((v) => v ?? []),
});
export type FleetStation = z.infer<typeof fleetStationSchema>;

const fleetStatusSchema = z.object({ stations: z.array(fleetStationSchema).nullish().transform((v) => v ?? []) });

/** The device service's station status with the build platform and update state each agent reports. */
export function useFleetStations(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["stations", "status", "fleet"],
    queryFn: () => apiFetch("/api/device/v1/stations/status", fleetStatusSchema).then((r) => r.stations),
    refetchInterval: 15_000,
  });
}
