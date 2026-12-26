import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  alarmSchema, alarmsResponse, analyticsSchema, drillSchema, drillScheduleSchema, drillsResponse, handoverSchema, handoversResponse, overrideSchema, overridesResponse, rotaSchema, ruleSchema, rulesResponse,
  summarySchema, teamSchema, teamsResponse, type DrillSchedule, type Level, type Member, type Rule, type Severity, type Subject,
} from "./schemas";

export const ALARMS_API = "/api/alarms/v1";

const enc = encodeURIComponent;
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (p: Record<string, string | number | boolean | null | undefined>) =>
  new URLSearchParams(
    Object.entries(p)
      .filter((e): e is [string, string | number | boolean] => e[1] !== null && e[1] !== undefined && e[1] !== "" && e[1] !== false)
      .map(([k, v]) => [k, String(v)]),
  ).toString();

export const ak = {
  all: ["alarms"] as const,
  list: (p: object) => ["alarms", "list", p] as const,
  one: (id: string) => ["alarms", "one", id] as const,
  summary: ["alarms", "summary"] as const,
  analytics: (days: number) => ["alarms", "analytics", days] as const,
  teams: ["alarms", "teams"] as const,
  rota: (p: object) => ["alarms", "rota", p] as const,
  overrides: (team: string) => ["alarms", "overrides", team] as const,
  handovers: (team: string) => ["alarms", "handovers", team] as const,
  rules: ["alarms", "rules"] as const,
  drills: ["alarms", "drills"] as const,
};

/** The board is what the person on duty watches: it refreshes often. */
const LIVE = 15_000;

export type AlarmFilter = { state?: "active" | "shelved" | "closed" | "all"; source?: string; severity?: string; team?: string; mine?: boolean; limit?: number };

export const useAlarms = (p: AlarmFilter = {}) =>
  useQuery({ queryKey: ak.list(p), queryFn: () => apiFetch(`${ALARMS_API}/alarms?${qs(p)}`, alarmsResponse).then((r) => r.alarms), refetchInterval: LIVE, placeholderData: keepPreviousData });
export const useAlarm = (id: string) => useQuery({ queryKey: ak.one(id), queryFn: () => apiFetch(`${ALARMS_API}/alarms/${enc(id)}`, alarmSchema), refetchInterval: 5_000 });
export const useSummary = () => useQuery({ queryKey: ak.summary, queryFn: () => apiFetch(`${ALARMS_API}/summary`, summarySchema), refetchInterval: LIVE });
export const useAnalytics = (days: number) =>
  useQuery({ queryKey: ak.analytics(days), queryFn: () => apiFetch(`${ALARMS_API}/analytics?${qs({ days })}`, analyticsSchema), placeholderData: keepPreviousData, refetchInterval: 60_000 });
export const useTeams = () => useQuery({ queryKey: ak.teams, queryFn: () => apiFetch(`${ALARMS_API}/teams`, teamsResponse).then((r) => r.teams), refetchInterval: 60_000 });
export const useRota = (p: { from: string; to: string; team?: string }) =>
  useQuery({ queryKey: ak.rota(p), queryFn: () => apiFetch(`${ALARMS_API}/rota?${qs(p)}`, rotaSchema), placeholderData: keepPreviousData, refetchInterval: 60_000 });
export const useOverrides = (team: string) =>
  useQuery({ queryKey: ak.overrides(team), queryFn: () => apiFetch(`${ALARMS_API}/overrides?${qs({ team })}`, overridesResponse).then((r) => r.overrides) });
export const useHandovers = (team: string) =>
  useQuery({ queryKey: ak.handovers(team), queryFn: () => apiFetch(`${ALARMS_API}/handovers?${qs({ team })}`, handoversResponse).then((r) => r.handovers) });
export const useRules = () => useQuery({ queryKey: ak.rules, queryFn: () => apiFetch(`${ALARMS_API}/rules`, rulesResponse).then((r) => r.rules) });

/** Read every two seconds while a drill runs, so its steps appear as they happen. */
export const useDrills = () =>
  useQuery({
    queryKey: ak.drills,
    queryFn: () => apiFetch(`${ALARMS_API}/drills`, drillsResponse),
    refetchInterval: (q) => (q.state.data?.drills.some((d) => d.result === "running") ? 2_000 : LIVE),
  });

/** A change can move any alarm, the rota or the summary, so everything the app shows is refreshed. */
function useAlarmsMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ak.all }) });
}

const none = z.unknown();

export const useAcknowledge = () => useAlarmsMutation(({ id, note }: { id: string; note: string }) => apiFetch(`${ALARMS_API}/alarms/${enc(id)}/acknowledge`, alarmSchema, send("POST", { note })));
export const useShelve = () =>
  useAlarmsMutation(({ id, minutes, reason }: { id: string; minutes: number; reason: string }) => apiFetch(`${ALARMS_API}/alarms/${enc(id)}/shelve`, alarmSchema, send("POST", { minutes, reason })));
export const useUnshelve = () => useAlarmsMutation(({ id, note }: { id: string; note: string }) => apiFetch(`${ALARMS_API}/alarms/${enc(id)}/unshelve`, alarmSchema, send("POST", { note })));
export const useResolve = () => useAlarmsMutation(({ id, note }: { id: string; note: string }) => apiFetch(`${ALARMS_API}/alarms/${enc(id)}/resolve`, alarmSchema, send("POST", { note })));
export const useAddNote = () => useAlarmsMutation(({ id, note }: { id: string; note: string }) => apiFetch(`${ALARMS_API}/alarms/${enc(id)}/notes`, alarmSchema, send("POST", { note })));
export type RaiseInput = { title: string; severity: Severity; detail: string; subject?: Subject };
export const useRaise = () => useAlarmsMutation((body: RaiseInput) => apiFetch(`${ALARMS_API}/alarms`, alarmSchema, send("POST", body)));

export type OverrideInput = { team_id: string; email: string; start: string; end: string; reason: string };
export const useCreateOverride = () => useAlarmsMutation((body: OverrideInput) => apiFetch(`${ALARMS_API}/overrides`, overrideSchema, send("POST", body)));
export const useDeleteOverride = () => useAlarmsMutation((id: string) => apiFetch(`${ALARMS_API}/overrides/${enc(id)}`, none, send("DELETE")));
export type SwapInput = { team_id: string; shift_a: number; shift_b: number; reason: string };
export const useSwap = () => useAlarmsMutation((body: SwapInput) => apiFetch(`${ALARMS_API}/swaps`, overridesResponse, send("POST", body)));
export const useWriteHandover = () =>
  useAlarmsMutation(({ team, shift, note }: { team: string; shift: number; note: string }) => apiFetch(`${ALARMS_API}/handovers/${enc(team)}/${shift}`, handoverSchema, send("PUT", { note })));

export type TeamInput = {
  display_name: string;
  description: string;
  members: Member[];
  head: string;
  rotation: { anchor: string; shift_hours: number; order: string[] };
  escalation: Level[];
  channels: string[];
};
export const useSaveTeam = () =>
  useAlarmsMutation(({ id, body }: { id?: string; body: TeamInput }) => apiFetch(id ? `${ALARMS_API}/teams/${enc(id)}` : `${ALARMS_API}/teams`, teamSchema, send(id ? "PUT" : "POST", body)));
export const useDeleteTeam = () => useAlarmsMutation((id: string) => apiFetch(`${ALARMS_API}/teams/${enc(id)}`, none, send("DELETE")));
export type RuleInput = Pick<Rule, "display_name" | "order" | "sources" | "subject_kinds" | "subject_ids" | "min_severity" | "team_id" | "notify" | "enabled">;
export const useSaveRule = () =>
  useAlarmsMutation(({ id, body }: { id?: string; body: RuleInput }) => apiFetch(id ? `${ALARMS_API}/rules/${enc(id)}` : `${ALARMS_API}/rules`, ruleSchema, send(id ? "PUT" : "POST", body)));
export const useDeleteRule = () => useAlarmsMutation((id: string) => apiFetch(`${ALARMS_API}/rules/${enc(id)}`, none, send("DELETE")));

export type DrillInput = Pick<DrillSchedule, "source" | "severity" | "limit_minutes">;
export const useStartDrill = () => useAlarmsMutation((body: DrillInput) => apiFetch(`${ALARMS_API}/drills`, drillSchema, send("POST", body)));
export const useStopDrill = () => useAlarmsMutation((id: string) => apiFetch(`${ALARMS_API}/drills/${enc(id)}/stop`, drillSchema, send("POST")));
export type DrillScheduleInput = DrillInput & Pick<DrillSchedule, "enabled" | "every_weeks" | "weekday" | "time" | "timezone">;
export const useSaveDrillSchedule = () => useAlarmsMutation((body: DrillScheduleInput) => apiFetch(`${ALARMS_API}/drills/schedule`, drillScheduleSchema, send("PUT", body)));
