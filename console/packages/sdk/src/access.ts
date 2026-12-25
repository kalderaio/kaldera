import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken } from "./api";

const ACCESS = "/api/access/v1/access";

const str = () => z.string().nullish().transform((v) => v ?? "");

export const remoteGrantSchema = z.object({
  /** The full resource name. */
  name: str(),
  id: z.string(),
  subject: z.string(),
  target: z.string(),
  reason: str(),
  fingerprint: str(),
  serial: str(),
  key_id: str(),
  principal: str(),
  issued_at: z.string(),
  expires_at: z.string(),
  revoked_at: z.string().nullish().transform((v) => v ?? null),
  revoked_by: str(),
});
export type RemoteGrant = z.infer<typeof remoteGrantSchema>;

export const remoteTargetSchema = z.object({
  /** The full resource name. */
  name: str(),
  id: z.string(),
  label: z.string(),
  hosts: z.array(z.string()).nullish().transform((v) => v ?? []),
  note: str(),
});
export type RemoteTarget = z.infer<typeof remoteTargetSchema>;

const minutesSchema = z.object({ min: z.number(), max: z.number(), default: z.number() });

export const remoteTargetsSchema = z.object({
  targets: z.array(remoteTargetSchema).nullish().transform((v) => v ?? []),
  principal: z.string(),
  duration_minutes: minutesSchema,
  fresh_session_minutes: z.number(),
  stations: z
    .object({ enabled: z.boolean(), principal: z.string(), duration_minutes: minutesSchema })
    .nullish()
    .transform((v) => v ?? { enabled: false, principal: "kalstation", duration_minutes: { min: 5, max: 120, default: 30 } }),
});
export type RemoteTargets = z.infer<typeof remoteTargetsSchema>;

export const sshCertificateSchema = z.object({
  grant: remoteGrantSchema,
  certificate: z.string(),
  known_hosts_line: z.string(),
  ssh_command: z.string(),
  login: z.string(),
  hosts: z.array(z.string()).nullish().transform((v) => v ?? []),
  expires_at: z.string(),
});
export type SshCertificate = z.infer<typeof sshCertificateSchema>;

export type SshCertificateRequest = { target: string; public_key: string; reason: string; duration_minutes: number };

/** A station's remote access window. */
export const stationSessionSchema = z.object({
  /** The full resource name. */
  name: str(),
  id: z.string(),
  station: z.string(),
  grant_id: z.string(),
  subject: z.string(),
  reason: str(),
  hostname: z.string(),
  created_at: z.string(),
  until: z.string(),
  ended_at: z.string().nullish().transform((v) => v ?? null),
  ended_by: str(),
  joins: z.number().nullish().transform((v) => v ?? 0),
  state: z.enum(["active", "ended", "expired"]),
});
export type StationSession = z.infer<typeof stationSessionSchema>;

export const stationSessionResultSchema = z.object({
  session: stationSessionSchema,
  grant: remoteGrantSchema,
  certificate: z.string(),
  /** Empty when the station has not reported its host key. */
  known_hosts_line: str(),
  ssh_command: z.string(),
  login: z.string(),
  hostname: z.string(),
  expires_at: z.string(),
});
export type StationSessionResult = z.infer<typeof stationSessionResultSchema>;

export type StationSessionRequest = { station: string; public_key: string; reason: string; duration_minutes: number };

/** The grant target of a station session. */
export function stationOfTarget(target: string): string | null {
  return target.startsWith("station:") ? target.slice("station:".length) : null;
}

const accessKeys = {
  all: ["access"] as const,
  grants: (since: string) => ["access", "grants", since] as const,
  targets: ["access", "targets"] as const,
  sessions: (station: string, active: boolean | undefined) => ["access", "station-sessions", station, active] as const,
};

/** Grants issued since the time given (or still valid then), newest first. */
export function useRemoteGrants(since: string, enabled = true) {
  return useQuery({
    queryKey: accessKeys.grants(since),
    queryFn: async () =>
      (await apiFetch(`${ACCESS}/grants?${new URLSearchParams({ since, limit: "1000" })}`, z.object({ grants: z.array(remoteGrantSchema).nullish().transform((v) => v ?? []) }))).grants,
    enabled,
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
}

export function useRemoteTargets(enabled = true) {
  return useQuery({ queryKey: accessKeys.targets, queryFn: () => apiFetch(`${ACCESS}/targets`, remoteTargetsSchema), enabled, staleTime: 300_000 });
}

/** Signs a certificate for the public key. The private key never leaves the person's machine. */
export function useRequestSshCertificate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: SshCertificateRequest) => apiFetch(`${ACCESS}/ssh-certificates`, sshCertificateSchema, { method: "POST", body: JSON.stringify(req) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: accessKeys.all }),
  });
}

/** Revokes a grant; servers refuse its certificate once they fetch the revocation list (every minute). */
export function useRevokeRemoteGrant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${ACCESS}/grants/${encodeURIComponent(id)}/revoke`, z.object({ grant: remoteGrantSchema }), { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: accessKeys.all }),
  });
}

/** Station sessions, newest first; station "" lists every station's. */
export function useStationSessions(station: string, active?: boolean, enabled = true) {
  return useQuery({
    queryKey: accessKeys.sessions(station, active),
    queryFn: async () => {
      const q = new URLSearchParams();
      if (station) q.set("station", station);
      if (active !== undefined) q.set("active", String(active));
      return (await apiFetch(`${ACCESS}/station-sessions?${q}`, z.object({ sessions: z.array(stationSessionSchema).nullish().transform((v) => v ?? []) }))).sessions;
    },
    enabled,
    refetchInterval: 15_000,
  });
}

/** Opens a time-limited session: the certificate for kalstation, and the request in the station's desired state. */
export function useOpenStationSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: StationSessionRequest) => apiFetch(`${ACCESS}/station-sessions`, stationSessionResultSchema, { method: "POST", body: JSON.stringify(req) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: accessKeys.all });
      qc.invalidateQueries({ queryKey: ["stations"] });
    },
  });
}

/** Ends a session now: the station leaves the private network and the certificate is revoked. */
export function useEndStationSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${ACCESS}/station-sessions/${encodeURIComponent(id)}/end`, z.object({ session: stationSessionSchema }), { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: accessKeys.all });
      qc.invalidateQueries({ queryKey: ["stations"] });
    },
  });
}

export type KeyCheck = "empty" | "private" | "notEd25519" | "multiple" | "malformed" | "ok";

/** A quick check before sending: one "ssh-ed25519 AAAA… [comment]" line. The service checks the key itself. */
export function checkPublicKey(text: string): KeyCheck {
  const t = text.trim();
  if (!t) return "empty";
  if (/PRIVATE KEY/.test(t)) return "private";
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1) return "multiple";
  const [type, blob] = t.split(/\s+/);
  if (type !== "ssh-ed25519") return /^(ssh-|ecdsa-|sk-)/.test(type ?? "") ? "notEd25519" : "malformed";
  // The blob starts with the length-prefixed name "ssh-ed25519" and is 68 base64 characters.
  if (!blob || !/^AAAAC3NzaC1lZDI1NTE5[A-Za-z0-9+/]+=*$/.test(blob) || blob.length !== 68) return "malformed";
  return "ok";
}

/** The key's file name without .pub, for the certificate's name and the ssh command. */
export function keyName(fileName: string | null | undefined): string {
  const base = (fileName ?? "").split(/[\\/]/).pop() ?? "";
  const name = base.replace(/\.pub$/i, "").replace(/[^A-Za-z0-9._-]/g, "");
  return name || "id_ed25519";
}

export function sshCommand(login: string, host: string, name: string): string {
  return `ssh -i ~/.ssh/${name} -o CertificateFile=~/.ssh/${name}-cert.pub ${login}@${host}`;
}

/** Whether the sign-in is too old to be granted a certificate (with a minute's margin for the request). */
export function signInTooOld(issuedAt: number | null, freshMinutes: number, now: number): boolean {
  return issuedAt !== null && now - issuedAt > (freshMinutes - 1) * 60_000;
}

/** When the current sign-in token was issued (ms), read from its claims; null for a token without them. */
export function sessionIssuedAt(token: string | null = getToken()): number | null {
  const body = token?.split(".")[0];
  if (!body || !token?.includes(".")) return null;
  try {
    const json = atob(body.replace(/-/g, "+").replace(/_/g, "/"));
    const iat = (JSON.parse(json) as { iat?: unknown }).iat;
    return typeof iat === "number" && iat > 0 ? iat * 1000 : null;
  } catch {
    return null;
  }
}
