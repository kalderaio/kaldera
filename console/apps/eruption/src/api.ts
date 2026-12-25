/**
 * What the page reads. Each service answers on its own, with the person's own rights, so one that is down or not
 * theirs to read leaves a named gap and the rest of the page goes on.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { z } from "zod";
import { activityAlertSchema, ApiError, apiFetch, useCatalogueStream } from "@openkaldera/sdk";

const EVENTS = "/api/events/v1";
const ALARMS = "/api/alarms/v1";
const AVIATION = "/api/aviation/v1";

const str = z.string().nullish().transform((v) => v ?? "");
const strOrNull = z.string().nullish().transform((v) => v ?? null);
const numOrNull = z.number().nullish().transform((v) => v ?? null);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => (v ?? []) as z.infer<T>[]);

export const LEVELS = ["normal", "waspada", "siaga", "awas"] as const;
const levelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof levelSchema>;

export const eruptionSchema = z.object({
  id: z.string(),
  status: z.enum(["declared", "withdrawn"]),
  version: z.number(),
  began_at: z.string(),
  ended_at: strOrNull,
  note: str,
  alert_id: strOrNull,
  began_by: str,
  ended_by: str,
  created_at: z.string(),
  transitions: list(z.object({ at: z.string(), transition: z.string(), actor: str, comment: str })),
});
export type Eruption = z.infer<typeof eruptionSchema>;
const eruptionsSchema = z.object({ current: eruptionSchema.nullable(), eruptions: list(eruptionSchema), proposals: list(activityAlertSchema) });
export type Eruptions = z.infer<typeof eruptionsSchema>;

export const noteSchema = z.object({ id: z.string(), at: z.string(), kind: z.enum(["seen", "decided"]), text: z.string(), author: str });
export type Note = z.infer<typeof noteSchema>;

const levelsSchema = z.object({
  current: z.object({ level: levelSchema, since: z.string() }).nullable(),
  history: list(z.object({ id: z.number(), level: levelSchema, previous: levelSchema.nullish(), at: z.string(), by: str })),
});
export type Levels = z.infer<typeof levelsSchema>;

export const alarmSchema = z.object({
  id: z.string(),
  source: str,
  severity: z.enum(["critical", "high", "medium", "low"]),
  title: z.string(),
  subject: z.object({ kind: str, id: str }),
  state: z.enum(["raised", "acknowledged", "resolved", "cleared"]),
  shelved: z.boolean(),
  raised_at: z.string(),
  acknowledged_by: str,
});
export type Alarm = z.infer<typeof alarmSchema>;

export const aviationStateSchema = z.object({
  volcano: z.string(),
  colour_code: str,
  last_notice: z.object({ id: z.string(), sent_at: z.string() }).nullish(),
  open: z.object({ id: z.string() }).nullish(),
  due: z.object({ state: z.enum(["none", "ok", "soon", "overdue"]), due_at: strOrNull }),
});
export type AviationState = z.infer<typeof aviationStateSchema>;

const noticeSchema = z.object({ id: z.string(), number: str, sent_at: strOrNull, sent_by: str, current_code: str, broadcast_id: strOrNull });
export type Notice = z.infer<typeof noticeSchema>;

const observationSchema = z.object({ id: z.string(), observed_at: z.string(), height_m: numOrNull, height_ref: str, direction: str, created_by: str });
export type Observation = z.infer<typeof observationSchema>;

const broadcastSchema = z.object({ id: z.string(), title: z.string(), sent_at: strOrNull, sent_by: str, recipient_count: z.number() });
export type Broadcast = z.infer<typeof broadcastSchema>;

const entrySchema = z.object({
  id: z.string(),
  observed_at: z.string(),
  plume: z.object({ observed: z.boolean(), height_m: numOrNull, drift: str }).nullish(),
  activity: list(z.object({ kind: z.string(), direction: str })),
  sounds: list(z.string()),
  notes: str,
  created_by: str,
});
export type Entry = z.infer<typeof entrySchema>;

const rotaSchema = z.object({
  teams: list(z.object({
    team_id: z.string(),
    display_name: str,
    members: list(z.object({ email: z.string(), display_name: str })),
    on_duty: z.object({ primary: str, secondary: str, until: z.string() }),
  })),
});
export type Rota = z.infer<typeof rotaSchema>;

const seismicitySchema = z.object({ bins: list(z.string()), total: z.object({ counts: list(z.number()) }) });
export type Seismicity = z.infer<typeof seismicitySchema>;

export type PartState = "ok" | "loading" | "forbidden" | "down";
/** An answer kept from before a failure still counts as down: it is shown, and said to be old. */
export function partOf(q: Pick<UseQueryResult, "isError" | "isPending" | "error">): PartState {
  if (q.isError) return q.error instanceof ApiError && q.error.status === 403 ? "forbidden" : "down";
  return q.isPending ? "loading" : "ok";
}

const KEY = "eruption";
const key = (volcano: string, part: string, ...rest: string[]) => [KEY, volcano, part, ...rest] as const;
const qs = (p: Record<string, string>) => new URLSearchParams(p).toString();

function usePart<T>(volcano: string, part: string, url: string, schema: z.ZodType<T>, seconds: number, ...rest: string[]) {
  return useQuery({ queryKey: key(volcano, part, ...rest), queryFn: () => apiFetch(url, schema), enabled: !!volcano, refetchInterval: seconds * 1000, retry: 1, placeholderData: keepPreviousData });
}

export const useEruptions = (v: string) => usePart(v, "record", `${EVENTS}/eruptions?${qs({ volcano: v })}`, eruptionsSchema, 30);
export const useNotes = (v: string, start: string) => usePart(v, "notes", `${EVENTS}/eruption-notes?${qs({ volcano: v, start })}`, z.object({ notes: list(noteSchema) }), 60, start);
export const useLevels = (v: string) => usePart(v, "levels", `${EVENTS}/activity-levels?${qs({ volcano: v })}`, levelsSchema, 60);
export const useLastReport = (v: string) =>
  usePart(v, "report", `${EVENTS}/assessments?${qs({ volcano: v, status: "published", limit: "1" })}`, z.object({ assessments: list(z.object({ id: z.string(), published_at: strOrNull })) }), 60);
export const useSeismicity = (v: string, start: string, end: string) => usePart(v, "seismicity", `${EVENTS}/seismicity?${qs({ volcano: v, start, end, bin: "hour" })}`, seismicitySchema, 60, start);
/** Open alarms come first, then the newest closed ones. */
export const useAlarms = (v: string) => usePart(v, "alarms", `${ALARMS}/alarms?${qs({ state: "all", limit: "300" })}`, z.object({ alarms: list(alarmSchema) }), 15);
export const useRota = (v: string) => usePart(v, "rota", `${ALARMS}/rota`, rotaSchema, 120);
export const useAviation = (v: string) => usePart(v, "aviation", `${AVIATION}/volcanoes`, z.object({ volcanoes: list(aviationStateSchema) }), 60);
export const useNotices = (v: string, from: string) => usePart(v, "notices", `${AVIATION}/notices?${qs({ volcano: v, from })}`, z.object({ notices: list(noticeSchema) }), 60, from);
export const useObservations = (v: string, from: string) => usePart(v, "observations", `${AVIATION}/observations?${qs({ volcano: v, from })}`, z.object({ observations: list(observationSchema) }), 60, from);
export const useBroadcasts = (v: string) => usePart(v, "broadcasts", "/api/broadcast/v1/broadcasts", z.object({ broadcasts: list(broadcastSchema) }), 60);
export const useEntries = (v: string, from: string) => usePart(v, "entries", `/api/obslog/v1/entries?${qs({ volcano: v, from })}`, z.object({ entries: list(entrySchema) }), 60, from);
/** The volcano's time zone, in which the page shows its times. */
export const useZone = (v: string) => {
  const q = useQuery({ queryKey: [KEY, "zones"], queryFn: () => apiFetch(`${EVENTS}/volcanoes`, z.object({ volcanoes: list(z.object({ id: z.string(), timezone: str })) })), staleTime: 600_000, retry: 1 });
  return q.data?.volcanoes.find((x) => x.id === v)?.timezone || "UTC";
};

const REFRESH: Record<string, string[]> = { eruption: ["record"], "eruption-note": ["notes"], level: ["levels"], assessment: ["report"], alert: ["record", "alarms"], reconnect: ["record", "notes", "levels", "report"] };

/** What one person writes reaches every open page at once; the polls are the safety net. */
export function useLiveRecord(volcano: string) {
  const qc = useQueryClient();
  useCatalogueStream((m) => {
    for (const part of REFRESH[m.event] ?? []) void qc.invalidateQueries({ queryKey: key(volcano, part) });
  }, !!volcano);
}

const send = (method: string, body: unknown, version?: number): RequestInit => ({
  method,
  body: JSON.stringify(body),
  headers: version === undefined ? undefined : { "If-Match": `"${version}"` },
});

export type Period = { began_at: string; ended_at: string | null; note: string };
export type RecordChange =
  | { do: "declare"; period: Period; alertId?: string }
  | { do: "update"; eruption: Eruption; period: Period }
  | { do: "withdraw"; eruption: Eruption; reason: string }
  | { do: "dismiss"; alertId: string };

export function useChangeRecord(volcano: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: RecordChange) => {
      switch (c.do) {
        case "declare":
          await apiFetch(`${EVENTS}/eruptions`, z.unknown(), send("POST", { volcano, ...c.period, ...(c.alertId ? { alert_id: c.alertId } : {}) }));
          return;
        case "update":
          await apiFetch(`${EVENTS}/eruptions/${encodeURIComponent(c.eruption.id)}`, z.unknown(), send("PUT", c.period, c.eruption.version));
          return;
        case "withdraw":
          await apiFetch(`${EVENTS}/eruptions/${encodeURIComponent(c.eruption.id)}/withdraw`, z.unknown(), send("POST", { reason: c.reason }, c.eruption.version));
          return;
        case "dismiss":
          await apiFetch(`${EVENTS}/eruption-proposals/${encodeURIComponent(c.alertId)}/dismiss`, z.unknown(), { method: "POST" });
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key(volcano, "record") }),
  });
}

export function useAddNote(volcano: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (n: { kind: Note["kind"]; text: string }) => apiFetch(`${EVENTS}/eruption-notes`, noteSchema, send("POST", { volcano, ...n })),
    onSuccess: () => qc.invalidateQueries({ queryKey: key(volcano, "notes") }),
  });
}

export function useAcknowledge(volcano: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${ALARMS}/alarms/${encodeURIComponent(id)}/acknowledge`, z.unknown(), send("POST", {})),
    onSettled: () => qc.invalidateQueries({ queryKey: key(volcano, "alarms") }),
  });
}
