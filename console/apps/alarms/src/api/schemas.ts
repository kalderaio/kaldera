import { z } from "zod";

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SOURCES = ["events", "health", "lahar", "aviation", "twin", "gas", "similarity", "thermal", "infrasound", "criteria", "manual", "signal", "drill"] as const;
export type Source = (typeof SOURCES)[number];
export const SUBJECT_KINDS = ["station", "stream", "post", "gateway", "acquisition-server", "service", "application", "consumer-group", "river", "volcano", "catalogue", "other"] as const;
export const TARGETS = ["primary", "secondary", "head"] as const;
export type Target = (typeof TARGETS)[number];
export const PAGE_CHANNELS = ["email", "sms", "telegram"] as const;
export const SHIFT_HOURS = [4, 6, 8, 12, 24, 48, 72, 168] as const;

export const DRILL_RESULTS = ["running", "passed", "failed", "stopped"] as const;

const str = z.string();
const time = z.string();
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();

export const subjectSchema = z.object({ kind: str, id: str, label: str.default("") });
export type Subject = z.infer<typeof subjectSchema>;

export const stepSchema = z.object({ level: z.number(), target: str, email: str, at: time, status: str, broadcast_id: str.default(""), detail: str.default("") });
export type Step = z.infer<typeof stepSchema>;

export const entrySchema = z.object({ at: time, kind: str, by: str, note: str.default(""), severity: str.optional(), email: str.optional(), level: z.number().optional() });
export type Entry = z.infer<typeof entrySchema>;

export const rungSchema = z.object({
  level: z.number(), target: str, after_minutes: z.number(), due_at: opt(time), email: str, state: z.enum(["reached", "next", "waiting", "stopped"]), step: opt(stepSchema),
});
export type Rung = z.infer<typeof rungSchema>;

export const alarmSchema = z.object({
  name: str,
  id: str,
  dedup_key: str,
  source: str,
  source_ref: str.default(""),
  severity: z.enum(SEVERITIES),
  title: str,
  detail: str.default(""),
  subject: subjectSchema,
  state: z.enum(["raised", "acknowledged", "resolved", "cleared"]),
  active: z.boolean(),
  raised_at: time,
  last_seen: time,
  updated_at: time,
  acknowledged_at: opt(time),
  acknowledged_by: str.default(""),
  closed_at: opt(time),
  closed_by: str.default(""),
  shelf: opt(z.object({ until: time, reason: str, by: str, at: time })),
  shelved: z.boolean(),
  count: z.number(),
  flaps: z.number(),
  rule_id: str.default(""),
  team_id: str.default(""),
  team_name: str.default(""),
  notify: z.boolean(),
  assignee: str.default(""),
  steps: z.array(stepSchema),
  escalate_from: time,
  ladder: z.array(rungSchema),
  timeline: z.array(entrySchema),
  drill: opt(z.object({ result: z.enum(DRILL_RESULTS), deadline: time })),
});
export type Alarm = z.infer<typeof alarmSchema>;
export const alarmsResponse = z.object({ alarms: z.array(alarmSchema) });

export const drillStepSchema = z.object({
  step: z.enum(["source", "rule", "duty", "message", "acknowledge"]), status: z.enum(["ok", "warning", "failed", "waiting", "not_reached", "unchecked"]),
  at: opt(time), seconds: opt(z.number()), who: str.default(""), detail: str.default(""),
});
export type DrillStep = z.infer<typeof drillStepSchema>;
export const drillSchema = z.object({
  id: str, name: str, source: str, severity: z.enum(SEVERITIES), started_at: time, started_by: str, limit_minutes: z.number(), deadline: time,
  result: z.enum(DRILL_RESULTS), failed_at: str.default(""), ended_at: opt(time), team_name: str.default(""), levels: z.number(), steps: z.array(drillStepSchema),
});
export type Drill = z.infer<typeof drillSchema>;
export const drillScheduleSchema = z.object({
  enabled: z.boolean(), source: str, severity: z.enum(SEVERITIES), limit_minutes: z.number(), every_weeks: z.number(), weekday: z.number(), time: str, timezone: str,
  next_at: opt(time), skipped_at: opt(time), updated_at: opt(time), updated_by: str.default(""),
});
export type DrillSchedule = z.infer<typeof drillScheduleSchema>;
export const drillsResponse = z.object({ drills: z.array(drillSchema), schedule: drillScheduleSchema, blocked: str.default("") });

export const memberSchema = z.object({ email: str, display_name: str });
export type Member = z.infer<typeof memberSchema>;
export const levelSchema = z.object({ after_minutes: z.number(), target: z.enum(TARGETS) });
export type Level = z.infer<typeof levelSchema>;

export const dutySchema = z.object({
  primary: str, secondary: str, head: str, shift: z.number(), shift_start: time, shift_end: time, override_id: str.default(""), until: time,
});
export type Duty = z.infer<typeof dutySchema>;
export const handoffSchema = z.object({ at: time, from: str, to: str }).nullable();
export type Handoff = z.infer<typeof handoffSchema>;

export const teamSchema = z.object({
  name: str,
  id: str,
  display_name: str,
  description: str.default(""),
  members: z.array(memberSchema),
  head: str,
  rotation: z.object({ anchor: time, shift_hours: z.number(), order: z.array(str) }),
  escalation: z.array(levelSchema),
  channels: z.array(str),
  on_duty: dutySchema,
  next_handover: handoffSchema,
  updated_at: time,
  updated_by: str.default(""),
});
export type Team = z.infer<typeof teamSchema>;
export const teamsResponse = z.object({ teams: z.array(teamSchema) });

export const segmentSchema = z.object({ start: time, end: time, email: str, kind: z.enum(["rotation", "override", "swap"]), override_id: str.default(""), shift: z.number() });
export type Segment = z.infer<typeof segmentSchema>;
export const handoverSchema = z.object({ id: str, team_id: str, shift: z.number(), start: time, end: time, email: str, note: str, by: str, at: time });
export type Handover = z.infer<typeof handoverSchema>;
export const rotaSchema = z.object({
  from: time,
  to: time,
  now: time,
  teams: z.array(
    z.object({
      team_id: str, display_name: str, members: z.array(memberSchema), head: str, shift_hours: z.number(), on_duty: dutySchema, next_handover: handoffSchema,
      segments: z.array(segmentSchema), handovers: z.array(handoverSchema),
    }),
  ),
});
export type Rota = z.infer<typeof rotaSchema>;
export type TeamRota = Rota["teams"][number];

export const overrideSchema = z.object({
  name: str, id: str, team_id: str, start: time, end: time, email: str, replaces: str.default(""), kind: z.enum(["override", "swap"]), swap_id: str.default(""), reason: str.default(""),
  created_at: time, created_by: str,
});
export type Override = z.infer<typeof overrideSchema>;
export const overridesResponse = z.object({ overrides: z.array(overrideSchema) });
export const handoversResponse = z.object({ handovers: z.array(handoverSchema) });

export const ruleSchema = z.object({
  name: str, id: str, display_name: str, order: z.number(), sources: z.array(str), subject_kinds: z.array(str), subject_ids: z.array(str).default([]),
  min_severity: z.enum(SEVERITIES), team_id: str, notify: z.boolean(), enabled: z.boolean(), updated_at: time, updated_by: str.default(""),
});
export type Rule = z.infer<typeof ruleSchema>;
export const rulesResponse = z.object({ rules: z.array(ruleSchema) });

export const sourceStatusSchema = z.object({ source: str, mode: str, last_ok: opt(time), last_error: str.default(""), error_at: opt(time) });
export type SourceStatus = z.infer<typeof sourceStatusSchema>;

export const summarySchema = z.object({
  active: z.record(str, z.number()),
  unacknowledged: z.number(),
  acknowledged: z.number(),
  shelved: z.number(),
  standing: z.number(),
  unrouted: z.number(),
  mine: z.number(),
  by_source: z.record(str, z.number()),
  by_subject_kind: z.record(str, z.number()),
  raised_24h: z.number(),
  duty: z.array(z.object({ team_id: str, display_name: str, on_duty: dutySchema, next_handover: handoffSchema, members: z.array(memberSchema) })),
  sources: z.array(sourceStatusSchema),
});
export type Summary = z.infer<typeof summarySchema>;

const subjectRef = z.object({ alarm_id: str, title: str, source: str, subject: subjectSchema, severity: z.enum(SEVERITIES) });
export const analyticsSchema = z.object({
  from: time,
  to: time,
  days: z.number(),
  hours: z.array(z.object({ hour: time, count: z.number(), by_severity: z.record(str, z.number()) })),
  total: z.number(),
  per_hour: z.number(),
  peak_hour: z.number(),
  flood_hours: z.number(),
  chattering: z.array(subjectRef.extend({ dedup_key: str, raises: z.number(), flaps: z.number(), last: time })),
  standing: z.array(subjectRef.extend({ state: str, raised_at: time, hours: z.number(), shelved: z.boolean() })),
  by_source: z.record(str, z.number()),
  acknowledged: z.number(),
  acknowledged_within_10m: z.number(),
  mean_minutes_to_acknowledge: z.number().nullable(),
  benchmarks: z.record(str, z.number()),
});
export type Analytics = z.infer<typeof analyticsSchema>;
