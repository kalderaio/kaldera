import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";
import {
  auditIntegritySchema,
  auditPageSchema,
  auditResponseSchema,
  catalogResponseSchema,
  loginResponseSchema,
  meSchema,
  serviceTokenResponseSchema,
  usersResponseSchema,
  groupsResponseSchema,
  groupSchema,
  presetsResponseSchema,
  resourceAccessSchema,
  principalBindingsSchema,
  bindingSchema,
  checkResultSchema,
  type CheckResult,
  type GroupMember,
  desiredStateSchema,
  gapsResponseSchema,
  observationsResponseSchema,
  statusResponseSchema,
  type DesiredState,
} from "./schemas";
import { PLATFORM_SERVICES, type ServiceInfo } from "./services";

// Query keys are arrays so that invalidating a prefix refreshes everything beneath it.
export const keys = {
  stations: ["stations"] as const,
  stationStatus: ["stations", "status"] as const,
  desired: (id: string) => ["stations", id, "desired"] as const,
  observations: (params: ObservationParams) => ["observations", params] as const,
  gaps: (station: string, channel: string) => ["gaps", station, channel] as const,
  catalog: ["catalog"] as const,
  health: (id: string) => ["health", id] as const,
};

export function useStationStatus() {
  return useQuery({
    queryKey: keys.stationStatus,
    queryFn: () => apiFetch("/api/device/v1/stations/status", statusResponseSchema),
    refetchInterval: 5_000,
  });
}

export function useDesiredState(stationId: string) {
  return useQuery({
    queryKey: keys.desired(stationId),
    queryFn: () =>
      apiFetch(`/api/device/v1/stations/${encodeURIComponent(stationId)}/desired-state`, desiredStateSchema),
    enabled: stationId !== "",
  });
}

export type DesiredStateInput = Pick<DesiredState, "sample_interval_ms" | "channels">;

export function useSaveDesiredState(stationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DesiredStateInput) =>
      apiFetch(
        `/api/device/v1/stations/${encodeURIComponent(stationId)}/desired-state`,
        desiredStateSchema,
        { method: "PUT", body: JSON.stringify(input) },
      ),
    onSuccess: async () => {
      // The status page and the station page both show the desired version.
      await qc.invalidateQueries({ queryKey: keys.desired(stationId) });
      await qc.invalidateQueries({ queryKey: keys.stationStatus });
    },
  });
}

export type ObservationParams = {
  station: string;
  channel: string;
  from: string;
  to: string;
  limit: number;
};

export function useObservations(params: ObservationParams | null) {
  return useQuery({
    queryKey: params ? keys.observations(params) : ["observations", "none"],
    enabled: params !== null,
    placeholderData: keepPreviousData,
    queryFn: () => {
      if (!params) throw new Error("no query");
      const q = new URLSearchParams({
        station: params.station,
        channel: params.channel,
        from: params.from,
        to: params.to,
        limit: String(params.limit),
      });
      return apiFetch(`/api/data/v1/observations?${q}`, observationsResponseSchema);
    },
  });
}

export function useGaps(station: string, channel: string) {
  return useQuery({
    queryKey: keys.gaps(station, channel),
    queryFn: () =>
      apiFetch(
        `/api/data/v1/channels/${encodeURIComponent(station)}/${encodeURIComponent(channel)}/gaps`,
        gapsResponseSchema,
      ),
    refetchInterval: 15_000,
  });
}

export function useCatalog() {
  return useQuery({
    queryKey: keys.catalog,
    queryFn: async () => (await apiFetch("/api/data/v1/catalog", catalogResponseSchema)).apps,
    staleTime: 60_000,
  });
}

/** What a service's /readyz says (platform/internal/server). */
export type Readiness = "ready" | "not_ready" | "restarting" | "not_answering";

export type HealthResult = {
  /** Ready to serve: /readyz answered 200. */
  ok: boolean;
  readiness: Readiness;
  /** The failing checks a not-ready service names ("state", "clickhouse"), with their error text. */
  checks: { name: string; error: string }[];
  latencyMs: number | null;
  checkedAt: number;
  /** The HTTP status of a failed probe, or "unreachable" when nothing answered (network error or timeout). */
  error: number | "unreachable" | null;
};

/**
 * Reads a /readyz answer: 200 is ready; "shutting down" (503 while draining in a rollout) is restarting, not a
 * fault; "not ready: <check>: <error>; <check>: <error>" names the failing checks; any other failure is not
 * ready without names.
 */
export function parseReadyz(status: number, body: string): Pick<HealthResult, "ok" | "readiness" | "checks"> {
  if (status >= 200 && status < 300) return { ok: true, readiness: "ready", checks: [] };
  const text = body.trim();
  if (/^shutting down/i.test(text)) return { ok: false, readiness: "restarting", checks: [] };
  const m = /^not ready:\s*(.*)$/is.exec(text);
  const checks = m
    ? m[1]!
        .split(/;\s*/)
        .map((part) => {
          const i = part.indexOf(":");
          return i < 0 ? { name: part.trim(), error: "" } : { name: part.slice(0, i).trim(), error: part.slice(i + 1).trim() };
        })
        .filter((c) => c.name)
    : [];
  return { ok: false, readiness: "not_ready", checks };
}

async function probe(service: ServiceInfo): Promise<HealthResult> {
  const started = performance.now();
  try {
    // Readiness, not liveness: /readyz is 503 when a dependency (a database, the ClickHouse store) is down,
    // which /healthz would still answer 200 for.
    const res = await fetch(`${service.prefix}/readyz`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const latencyMs = Math.round(performance.now() - started);
    const body = res.ok ? "" : await res.text().catch(() => "");
    return { ...parseReadyz(res.status, body), latencyMs, checkedAt: Date.now(), error: res.ok ? null : res.status };
  } catch {
    return { ok: false, readiness: "not_answering", checks: [], latencyMs: null, checkedAt: Date.now(), error: "unreachable" };
  }
}

/** Health of every platform service, each probed independently. */
export function useServiceHealth() {
  const all = PLATFORM_SERVICES;
  const results = useQueries({
    queries: all.map((s) => ({
      queryKey: keys.health(s.id),
      queryFn: () => probe(s),
      refetchInterval: 10_000,
    })),
  });
  return all.map((service, i) => ({
    service,
    ...(results[i]?.data ?? ({ ok: false, readiness: "not_answering", checks: [], latencyMs: null, checkedAt: 0, error: null } satisfies HealthResult)),
    loading: results[i]?.isPending ?? true,
  }));
}

// Identity. Calls go through /api/iam; each administrative call needs its permission on the platform or resource.

export function useMe(enabled = true) {
  return useQuery({
    queryKey: ["iam", "me"] as const,
    queryFn: () => apiFetch("/api/iam/v1/me", meSchema),
    enabled,
    staleTime: 30_000,
  });
}

export function useIamUsers(enabled = true) {
  return useQuery({
    queryKey: ["iam", "users"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/users", usersResponseSchema)).users,
    enabled,
  });
}

export function useIamGroups(enabled = true) {
  return useQuery({
    queryKey: ["iam", "groups"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/groups", groupsResponseSchema)).groups,
    enabled,
    staleTime: 30_000,
  });
}

export function useIamGroup(id: string, enabled = true) {
  return useQuery({
    queryKey: ["iam", "groups", id] as const,
    queryFn: () => apiFetch(`/api/iam/v1/groups/${encodeURIComponent(id)}`, groupSchema),
    enabled: enabled && id !== "",
  });
}

export type GroupInput = { display_name: string; description: string };

export function usePresets(enabled = true) {
  return useQuery({
    queryKey: ["iam", "presets"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/presets", presetsResponseSchema)).presets,
    enabled,
    staleTime: 300_000,
  });
}

export function useCreateGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GroupInput & { id: string; members?: GroupMember[] }) => apiFetch("/api/iam/v1/groups", groupSchema, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

export function useUpdateGroup(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GroupInput) => apiFetch(`/api/iam/v1/groups/${encodeURIComponent(id)}`, groupSchema, { method: "PUT", body: JSON.stringify({ id, ...input }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

export function useSetGroupMembers(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (members: GroupMember[]) => apiFetch(`/api/iam/v1/groups/${encodeURIComponent(id)}/members`, z.unknown(), { method: "PUT", body: JSON.stringify({ members }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

export function useDeleteGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/iam/v1/groups/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

/** Changes when a person's account ends (null: never), or disables or enables it. */
export function useUpdateIamUser(email: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { expires_at?: string | null; disabled?: boolean }) =>
      apiFetch(`/api/iam/v1/users/${encodeURIComponent(email)}`, z.unknown(), { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

/** Who holds which roles on a resource, directly, through groups and through the resources that contain it. */
export function useResourceAccess(resource: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["iam", "bindings", "resource", resource ?? ""] as const,
    queryFn: () => apiFetch(`/api/iam/v1/bindings?${new URLSearchParams({ resource: resource ?? "" })}`, resourceAccessSchema),
    enabled: enabled && !!resource,
    staleTime: 15_000,
  });
}

/** The bindings a principal holds directly and, for a person, through their groups. */
export function usePrincipalBindings(principal: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ["iam", "bindings", "principal", principal ?? ""] as const,
    queryFn: async () => (await apiFetch(`/api/iam/v1/bindings?${new URLSearchParams({ principal: principal ?? "" })}`, principalBindingsSchema)).bindings,
    enabled: enabled && !!principal,
    staleTime: 15_000,
  });
}

export type BindingInput = { resource: string; role: string; principal: string; valid_until?: string | null };

const bindingBody = (bindings: BindingInput[]) =>
  JSON.stringify({ bindings: bindings.map(({ valid_until, ...b }) => (valid_until ? { ...b, valid_until } : b)) });

/** Grants and withdraws roles; everything under ["iam"] refreshes, including the caller's own permissions. */
export function useChangeBindings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ grant = [], withdraw = [] }: { grant?: BindingInput[]; withdraw?: BindingInput[] }) => {
      if (withdraw.length) await apiFetch("/api/iam/v1/bindings", z.unknown(), { method: "DELETE", body: bindingBody(withdraw) });
      if (grant.length) await apiFetch("/api/iam/v1/bindings", z.unknown(), { method: "PUT", body: bindingBody(grant) });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

export function useApplyPreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { preset: string; principal: string; resources?: Record<string, string[]>; valid_until?: string | null }) =>
      apiFetch(`/api/iam/v1/presets/${encodeURIComponent(input.preset)}/apply`, z.object({ bindings: z.array(bindingSchema).nullish().transform((v) => v ?? []) }), {
        method: "POST",
        body: JSON.stringify({ principal: input.principal, ...(input.resources ? { resources: input.resources } : {}), ...(input.valid_until ? { valid_until: input.valid_until } : {}) }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

/** "Can X do Y on Z?": about the caller when principal is empty. */
export async function checkAccess(q: { principal?: string; permission: string; resource: string }): Promise<CheckResult> {
  const p = new URLSearchParams({ permission: q.permission, resource: q.resource });
  if (q.principal) p.set("principal", q.principal);
  return apiFetch(`/api/iam/v1/check?${p}`, checkResultSchema);
}

export type AuditQuery = { limit: number; offset: number; service?: string; actor?: string; action?: string; since?: string };

/** One page of the audit log, filtered on the server; the previous page stays shown while the next loads. */
export function useAuditPage(q: AuditQuery, enabled = true) {
  const p = new URLSearchParams({ limit: String(q.limit), offset: String(q.offset) });
  if (q.service) p.set("service", q.service);
  if (q.actor) p.set("actor", q.actor);
  if (q.action) p.set("action", q.action);
  if (q.since) p.set("since", q.since);
  return useQuery({
    queryKey: ["iam", "audit", "page", p.toString()] as const,
    queryFn: () => apiFetch(`/api/iam/v1/audit?${p}`, auditPageSchema),
    enabled,
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  });
}

const integrityKey = ["iam", "audit-integrity"] as const;

export function useAuditIntegrity(enabled = true) {
  return useQuery({ queryKey: integrityKey, queryFn: () => apiFetch("/api/iam/v1/audit/integrity", auditIntegritySchema), enabled, refetchInterval: 60_000 });
}

/** Has IAM check every entry now. */
export function useCheckAudit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch("/api/iam/v1/audit/integrity", auditIntegritySchema, { method: "POST" }),
    onSuccess: (r) => qc.setQueryData(integrityKey, r),
  });
}

/** IAM's own latest 500 events: for summaries (tiles, a user's recent changes), not for the log itself. */
export function useAudit(enabled: boolean) {
  return useQuery({
    queryKey: ["iam", "audit"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/audit?limit=500&service=iam", auditResponseSchema)).events,
    enabled,
    refetchInterval: 15_000,
  });
}

/** Creates a person, with their first bindings when given (their principal is filled in by IAM). */
/** Adds a person; the answer holds the temporary password for their first sign-in, shown only once. */
export function useCreateIamUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; display_name: string; bindings?: Omit<BindingInput, "principal">[] }) =>
      apiFetch("/api/iam/v1/users", z.object({ email: z.string(), password: z.string().min(1), password_expires_at: z.string() }), {
        method: "POST",
        body: JSON.stringify(input),
      }),
    gcTime: 0,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

export function useIssueServiceToken() {
  const qc = useQueryClient();
  return useMutation({
    /** A token names its principal only; never_expires is for device tokens. Grant it what it needs with bindings. */
    mutationFn: (input: { kind: "service" | "device"; subject: string; ttl_hours?: number; never_expires?: boolean }) =>
      apiFetch("/api/iam/v1/service-tokens", serviceTokenResponseSchema, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
      qc.invalidateQueries({ queryKey: ["iam", "service-tokens"] });
    },
  });
}

export function useLogin() {
  return useMutation({
    mutationFn: (input: { email: string; password: string }) =>
      apiFetch("/api/iam/v1/auth/login", loginResponseSchema, {
        method: "POST",
        body: JSON.stringify(input),
      }),
  });
}

/** Service tokens: never the token itself; revoked tokens carry revoked_at and revoked_by. */
export const serviceTokenSchema = z.object({
  id: z.string(),
  subject: z.string(),
  kind: z.string().nullish().transform((v) => v ?? ""),
  principal: z.string().nullish().transform((v) => v ?? ""),
  issued_by: z.string().nullish().transform((v) => v ?? ""),
  issued_at: z.string(),
  expires_at: z.string(),
  never_expires: z.boolean().nullish().transform((v) => v ?? false),
  revoked_at: z.string().nullish(),
  revoked_by: z.string().nullish(),
});
export type ServiceToken = z.infer<typeof serviceTokenSchema>;

export function useServiceTokens(enabled = true) {
  return useQuery({
    queryKey: ["iam", "service-tokens"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/service-tokens", z.object({ tokens: z.array(serviceTokenSchema).nullish().transform((v) => v ?? []) }))).tokens,
    enabled,
  });
}

/** Revokes a token (idempotent). Services refuse it within about 30 seconds. */
export function useRevokeServiceToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/iam/v1/service-tokens/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["iam", "service-tokens"] });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}
