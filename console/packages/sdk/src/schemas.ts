import { z } from "zod";

// Schemas mirror the JSON the platform services return. They are checked on every response.

export const channelSchema = z.object({ id: z.string(), unit: z.string() });

export const stationStatusSchema = z.enum(["online", "offline", "never_seen"]);
export type StationStatus = z.infer<typeof stationStatusSchema>;

/** A request for a station's full logs; it may have ended already. */
export const logRequestSchema = z.object({ level: z.enum(["info", "debug"]), until: z.string() });
export type LogRequest = z.infer<typeof logRequestSchema>;

/** A remote access session the desired state asks the station for; it may have ended already. */
export const remoteAccessRequestSchema = z.object({ session_id: z.string(), until: z.string() });
export type RemoteAccessRequest = z.infer<typeof remoteAccessRequestSchema>;

/** Where the station is with remote access, from its last heartbeat. */
export const remoteAccessStatusSchema = z.object({
  state: z.enum(["off", "joining", "connected", "failed", "refused"]).catch("off"),
  session_id: z.string().nullish().transform((v) => v ?? ""),
  until: z.string().nullish().transform((v) => v ?? ""),
  detail: z.string().nullish().transform((v) => v ?? ""),
  host_key: z.string().nullish().transform((v) => v ?? ""),
});
export type RemoteAccessStatus = z.infer<typeof remoteAccessStatusSchema>;

export const stationRowSchema = z.object({
  station_id: z.string(),
  /** The station's full resource name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  status: stationStatusSchema,
  /** Go's zero time ("0001-01-01T00:00:00Z") means never. */
  last_seen: z.string(),
  pending_bytes: z.number(),
  agent_version: z.string().nullish().transform((v) => v ?? ""),
  desired_version: z.number(),
  channels: z.array(channelSchema).nullish().transform((v) => v ?? []),
  sample_interval_ms: z.number(),
  logs: logRequestSchema.nullish(),
  desired_remote_access: remoteAccessRequestSchema.nullish(),
  remote_access: remoteAccessStatusSchema.nullish(),
});
export type StationRow = z.infer<typeof stationRowSchema>;

export const statusResponseSchema = z.object({
  stations: z.array(stationRowSchema).nullish().transform((v) => v ?? []),
  checked_at: z.string(),
});

export const desiredStateSchema = z.object({
  station_id: z.string(),
  /** The station's full resource name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  version: z.number(),
  sample_interval_ms: z.number(),
  channels: z.array(channelSchema).nullish().transform((v) => v ?? []),
});
export type DesiredState = z.infer<typeof desiredStateSchema>;

export const observationSchema = z.object({
  station_id: z.string(),
  channel_id: z.string(),
  seq: z.number(),
  time: z.string(),
  value: z.number(),
  unit: z.string(),
  quality: z.number(),
});
export type Observation = z.infer<typeof observationSchema>;

export const observationsResponseSchema = z.object({
  station_id: z.string(),
  channel_id: z.string(),
  count: z.number(),
  items: z.array(observationSchema).nullish().transform((v) => v ?? []),
});

export const gapsResponseSchema = z.object({
  station_id: z.string(),
  channel_id: z.string(),
  count: z.number(),
  min_seq: z.number(),
  max_seq: z.number(),
  missing: z.number(),
});
export type GapsResponse = z.infer<typeof gapsResponseSchema>;

const appPortsSchema = z
  .record(z.string(), z.array(z.record(z.string(), z.unknown())))
  .nullish()
  .transform((v) => v ?? {});

export const appSchema = z.object({
  name: z.string(),
  owner: z.string(),
  language: z.string(),
  layer: z.string(),
  inputs: appPortsSchema,
  outputs: appPortsSchema,
  permissions: z.array(z.string()).nullish().transform((v) => v ?? []),
  freshness: z.string(),
  source: z.string(),
});
export type TenantApp = z.infer<typeof appSchema>;

export const catalogResponseSchema = z.object({
  apps: z.array(appSchema).nullish().transform((v) => v ?? []),
});

// Identity (IAM) responses.
/** A session token. amr lists how the person proved who they are ("pwd", then "mfa" and the method). */
export const authGrantSchema = z.object({
  token: z.string(),
  expires_at: z.string(),
  subject: z.string(),
  principal: z.string().nullish().transform((v) => v ?? ""),
  amr: z.array(z.string()).nullish().transform((v) => v ?? []),
  auth_time: z.string().nullish().transform((v) => v ?? ""),
  recovery_codes_remaining: z.number().nullish(),
});
export type AuthGrant = z.infer<typeof authGrantSchema>;

/** The password was right and a second step remains: verify an enrolled factor, or enrol a first one. */
export const mfaStepSchema = z.object({
  mfa: z.enum(["verify", "enrol", "password"]),
  ticket: z.string().min(1),
  ticket_expires_at: z.string(),
  methods: z.array(z.string()).nullish().transform((v) => v ?? []),
});
export type MfaStep = z.infer<typeof mfaStepSchema>;

export const loginResponseSchema = z.union([mfaStepSchema, authGrantSchema]);
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const meSchema = z.object({
  /** user:<email>, service:<name> or device:<id>. */
  principal: z.string().nullish().transform((v) => v ?? ""),
  /** The principal's full resource name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  subject: z.string(),
  kind: z.string(),
  expires_at: z.string().nullish(), // absent for a station token that never expires
  display_name: z.string().nullish(),
  /** Changes when the person's picture does; absent without one. */
  avatar_version: z.number().nullish(),
  groups: z.array(z.string()).nullish().transform((v) => v ?? []),
  /** Console apps the person may open by id, ["*"] for every app; empty means only the pages open to everyone. */
  apps: z.array(z.string()).nullish().transform((v) => v ?? []),
  /** When the account ends; expires_at above is the token's. */
  account_expires_at: z.string().nullish().transform((v) => v ?? null),
  /** A signed-in person's favourite apps, in their order; absent for other principals. */
  favorite_apps: z.array(z.string()).nullish(),
});
export type Me = z.infer<typeof meSchema>;

export const iamUserSchema = z.object({
  name: z.string().nullish().transform((v) => v ?? ""),
  principal: z.string().nullish().transform((v) => v ?? ""),
  email: z.string(),
  display_name: z.string().nullish().transform((v) => v ?? ""),
  avatar_version: z.number().nullish(),
  disabled: z.boolean().nullish().transform((v) => v ?? false),
  created_at: z.string(),
  expires_at: z.string().nullish().transform((v) => v ?? null),
  mfa_enrolled: z.boolean().nullish().transform((v) => v ?? false),
  /** Set while the person has yet to replace a temporary password. */
  password_temporary_until: z.string().nullish().transform((v) => v ?? null),
});
export type IamUser = z.infer<typeof iamUserSchema>;

export const groupMemberSchema = z.object({
  user: z.string(),
  expires_at: z.string().nullish().transform((v) => v ?? null),
});
export type GroupMember = z.infer<typeof groupMemberSchema>;

export const groupSchema = z.object({
  name: z.string().nullish().transform((v) => v ?? ""),
  id: z.string(),
  display_name: z.string().nullish().transform((v) => v ?? ""),
  description: z.string().nullish().transform((v) => v ?? ""),
  members: z.array(groupMemberSchema).nullish().transform((v) => v ?? []),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type Group = z.infer<typeof groupSchema>;

export const groupsResponseSchema = z.object({
  groups: z.array(groupSchema).nullish().transform((v) => v ?? []),
});

/** A role granted on a resource to a principal, optionally until a time. */
export const bindingSchema = z.object({
  resource: z.string(),
  role: z.string(),
  principal: z.string(),
  valid_until: z.string().nullish().transform((v) => v ?? null),
});
export type Binding = z.infer<typeof bindingSchema>;

/** One way a principal holds roles on a resource: directly, through a group, or on a resource that contains it. */
export const grantSchema = z.object({
  principal: z.string(),
  roles: z.array(z.string()).nullish().transform((v) => v ?? []),
  valid_until: z.string().nullish().transform((v) => v ?? null),
  source: z
    .object({
      resource: z.string().nullish().transform((v) => v ?? ""),
      object: z.string().nullish().transform((v) => v ?? ""),
      role: z.string().nullish().transform((v) => v ?? ""),
      group: z.string().nullish().transform((v) => v ?? ""),
      inherited: z.boolean().nullish().transform((v) => v ?? false),
    })
    .nullish()
    .transform((v) => v ?? { resource: "", object: "", role: "", group: "", inherited: false }),
});
export type Grant = z.infer<typeof grantSchema>;

export const resourceAccessSchema = z.object({
  resource: z.string(),
  grants: z.array(grantSchema).nullish().transform((v) => v ?? []),
});
export type ResourceAccess = z.infer<typeof resourceAccessSchema>;

export const principalBindingsSchema = z.object({
  principal: z.string(),
  bindings: z.array(bindingSchema).nullish().transform((v) => v ?? []),
});

export const checkResultSchema = z.object({
  principal: z.string().nullish().transform((v) => v ?? ""),
  permission: z.string(),
  resource: z.string(),
  relation: z.string().nullish().transform((v) => v ?? ""),
  object: z.string().nullish().transform((v) => v ?? ""),
  allowed: z.boolean(),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

export const permissionResultsSchema = z.object({
  results: z
    .array(z.object({ resource: z.string(), permission: z.string(), allowed: z.boolean() }))
    .nullish()
    .transform((v) => v ?? []),
});

/** A preset binding names its resource, or a parameter the caller fills with resources of a type. */
export const presetBindingSchema = z.object({
  role: z.string(),
  resource: z.string().nullish().transform((v) => v ?? ""),
  param: z.string().nullish().transform((v) => v ?? ""),
  type: z.string().nullish().transform((v) => v ?? ""),
});
export type PresetBinding = z.infer<typeof presetBindingSchema>;

/** A named set of bindings granted together, such as an analyst's or an intern's. */
export const presetSchema = z.object({
  id: z.string(),
  display_name: z.string().nullish().transform((v) => v ?? ""),
  description: z.string().nullish().transform((v) => v ?? ""),
  bindings: z.array(presetBindingSchema).nullish().transform((v) => v ?? []),
});
export type Preset = z.infer<typeof presetSchema>;

export const presetsResponseSchema = z.object({
  presets: z.array(presetSchema).nullish().transform((v) => v ?? []),
});

export const usersResponseSchema = z.object({
  users: z.array(iamUserSchema).nullish().transform((v) => v ?? []),
});

export const serviceTokenResponseSchema = z.object({
  token: z.string(),
  subject: z.string(),
  kind: z.string().nullish().transform((v) => v ?? ""),
  principal: z.string().nullish().transform((v) => v ?? ""),
  expires_at: z.string(),
  never_expires: z.boolean().nullish().transform((v) => v ?? false),
});

export const auditEventSchema = z.object({
  at: z.string(),
  service: z.string().default("iam"),
  actor: z.string(),
  via: z.string().optional(),
  action: z.string(),
  target: z.string(),
  detail: z.string(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

/** One page of the audit log, with the total matching the filters and the services, actors and actions to filter by. */
export const auditPageSchema = z.object({
  events: z.array(auditEventSchema).nullish().transform((v) => v ?? []),
  total: z.number().nullish().transform((v) => v ?? 0),
  services: z.array(z.string()).nullish().transform((v) => v ?? []),
  actors: z.array(z.string()).nullish().transform((v) => v ?? []),
  actions: z.array(z.string()).nullish().transform((v) => v ?? []),
});
export type AuditPage = z.infer<typeof auditPageSchema>;

/** Whether the audit log is as IAM wrote it. */
export const auditIntegritySchema = z.object({
  status: z.enum(["pending", "intact", "broken"]),
  checked_at: z.string().nullish(),
  entries: z.number(),
  seq: z.number(),
  seal: z.string(),
  found: z.number(),
  accepted: z.number(),
  problems: z.array(z.object({ kind: z.string(), seq: z.number().nullish(), at: z.string().nullish() })).nullish().transform((v) => v ?? []),
});
export type AuditIntegrity = z.infer<typeof auditIntegritySchema>;

export const auditResponseSchema = z.object({
  events: z.array(auditEventSchema).nullish().transform((v) => v ?? []),
});
