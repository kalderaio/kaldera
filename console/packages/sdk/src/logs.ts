import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { z } from "zod";
import { apiFetch } from "./api";
import { keys } from "./queries";
import type { LogRequest } from "./schemas";

const LOGS = "/api/logs/v1/logs";

export const LOG_LEVELS = ["error", "warn", "info", "debug", "unknown"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const levelSchema = z.enum(LOG_LEVELS).catch("unknown");

export const logServicesSchema = z.object({ services: z.array(z.string()).nullish().transform((v) => v ?? []) });
export const logStationsSchema = z.object({ stations: z.array(z.string()).nullish().transform((v) => v ?? []) });

export const logVolumeSchema = z.object({
  start: z.string(),
  end: z.string(),
  step_seconds: z.number(),
  by: z.enum(["level", "service", "station"]),
  times: z.array(z.string()).nullish().transform((v) => v ?? []),
  series: z
    .array(z.object({ key: z.string(), counts: z.array(z.number()).nullish().transform((v) => v ?? []) }))
    .nullish()
    .transform((v) => v ?? []),
});
export type LogVolume = z.infer<typeof logVolumeSchema>;

export const logLineSchema = z.object({
  time: z.string(),
  service: z.string(),
  station: z.string().nullish(),
  level: levelSchema,
  message: z.string(),
  request_id: z.string().nullish().transform((v) => v ?? ""),
  fields: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  raw: z.string().nullish().transform((v) => v ?? ""),
});
export type LogLine = z.infer<typeof logLineSchema>;

export const logLinesSchema = z.object({
  lines: z.array(logLineSchema).nullish().transform((v) => v ?? []),
  truncated: z.boolean().nullish().transform((v) => v ?? false),
});
export type LogLines = z.infer<typeof logLinesSchema>;

export type LogVolumeBy = "level" | "service" | "station";

/**
 * Filters shared by every route. `lastSeconds` asks for the window ending now, computed when the request is sent,
 * so a refetch slides with the clock; otherwise `start` and `end` (end omitted means now).
 */
export type LogFilters = {
  lastSeconds?: number;
  start?: string;
  end?: string;
  services?: string[];
  stations?: string[];
  /** Left out; leaving out stations keeps the lines with no station. */
  notServices?: string[];
  notStations?: string[];
  levels?: LogLevel[];
  q?: string;
  requestId?: string;
};

export type LogQueryOptions = { refetchInterval?: number | false; enabled?: boolean };

export function logParams(f: LogFilters, now = Date.now()): URLSearchParams {
  const p = new URLSearchParams();
  if (f.lastSeconds) p.set("start", new Date(now - f.lastSeconds * 1000).toISOString());
  else if (f.start) p.set("start", f.start);
  if (!f.lastSeconds && f.end) p.set("end", f.end);
  for (const s of f.services ?? []) p.append("service", s);
  for (const s of f.stations ?? []) p.append("station", s);
  for (const s of f.notServices ?? []) p.append("not_service", s);
  for (const s of f.notStations ?? []) p.append("not_station", s);
  for (const l of f.levels ?? []) p.append("level", l);
  if (f.q) p.set("q", f.q);
  if (f.requestId) p.set("request_id", f.requestId);
  return p;
}

const logKeys = {
  services: (f: LogFilters) => ["logs", "services", f.lastSeconds ?? null, f.start ?? null, f.end ?? null, f.stations ?? null] as const,
  stations: (f: LogFilters) => ["logs", "stations", f.lastSeconds ?? null, f.start ?? null, f.end ?? null] as const,
  volume: (f: LogFilters, by: LogVolumeBy) => ["logs", "volume", by, f] as const,
  lines: (f: LogFilters, limit: number) => ["logs", "lines", limit, f] as const,
};

/** The services with logs; with `stations`, only those stations' services. */
export function useLogServices(f: Pick<LogFilters, "lastSeconds" | "start" | "end" | "stations"> = {}, o: LogQueryOptions = {}) {
  return useQuery({
    queryKey: logKeys.services(f),
    queryFn: () => {
      const p = logParams({ lastSeconds: f.lastSeconds, start: f.start, end: f.end, stations: f.stations });
      return apiFetch(`${LOGS}/services${p.size ? `?${p}` : ""}`, logServicesSchema).then((r) => r.services);
    },
    staleTime: 60_000,
    enabled: o.enabled,
  });
}

export function useLogStations(f: Pick<LogFilters, "lastSeconds" | "start" | "end"> = {}, o: LogQueryOptions = {}) {
  return useQuery({
    queryKey: logKeys.stations(f),
    queryFn: () => {
      const p = logParams({ lastSeconds: f.lastSeconds, start: f.start, end: f.end });
      return apiFetch(`${LOGS}/stations${p.size ? `?${p}` : ""}`, logStationsSchema).then((r) => r.stations);
    },
    staleTime: 60_000,
    enabled: o.enabled,
  });
}

export function useLogVolume(f: LogFilters, by: LogVolumeBy = "level", o: LogQueryOptions = {}) {
  return useQuery({
    queryKey: logKeys.volume(f, by),
    queryFn: () => {
      const p = logParams(f);
      p.set("by", by);
      return apiFetch(`${LOGS}/volume?${p}`, logVolumeSchema);
    },
    placeholderData: keepPreviousData,
    refetchInterval: o.refetchInterval,
    enabled: o.enabled,
  });
}

const lineKey = (l: Pick<LogLine, "time" | "service" | "message">) => `${l.time}\u0000${l.service}\u0000${l.message}`;

/**
 * Appends an older page to the lines so far. Asking again with `end` at the oldest line's time can return lines
 * at that same time once more; those are dropped.
 */
export function mergeOlderLines(lines: LogLine[], older: LogLine[]): LogLine[] {
  const oldest = lines[lines.length - 1]?.time;
  if (!oldest) return [...lines, ...older];
  const boundary = new Set(lines.filter((l) => l.time === oldest).map(lineKey));
  return [...lines, ...older.filter((l) => !(l.time === oldest && boundary.has(lineKey(l))))];
}

/** The lines, newest first, with "load older" pages appended; `truncated` is whether older lines remain. */
export function useLogLines(f: LogFilters, limit = 200, o: LogQueryOptions = {}) {
  const q = useInfiniteQuery({
    queryKey: logKeys.lines(f, limit),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = logParams(f);
      if (pageParam) p.set("end", pageParam);
      p.set("limit", String(limit));
      return apiFetch(`${LOGS}/lines?${p}`, logLinesSchema);
    },
    getNextPageParam: (last, _all, lastParam) => {
      const oldest = last.lines[last.lines.length - 1]?.time;
      // A page that is all one instant cannot move the boundary further back.
      return last.truncated && oldest && oldest !== lastParam ? oldest : undefined;
    },
    placeholderData: keepPreviousData,
    refetchInterval: o.refetchInterval,
    enabled: o.enabled,
  });
  const pages = q.data?.pages;
  const lines = useMemo(() => (pages ?? []).reduce<LogLine[]>((acc, p) => mergeOlderLines(acc, p.lines), []), [pages]);
  return { ...q, lines, truncated: q.hasNextPage };
}

/** The lines from `since` to now, newest first, for following a view as lines arrive. */
export function fetchNewerLogLines(f: LogFilters, since: string, limit = 500): Promise<LogLines> {
  const p = logParams({ ...f, lastSeconds: undefined, start: since, end: undefined });
  p.set("limit", String(limit));
  return apiFetch(`${LOGS}/lines?${p}`, logLinesSchema);
}

const CONTEXT_SPAN_MS = 3600_000;

/** Lines of the same source around a line: the `n` before it (end at its time) and the `n` after it (from its time, oldest first). */
export function logContextParams(l: Pick<LogLine, "time" | "service" | "station">, side: "before" | "after", n: number, now = Date.now()): URLSearchParams {
  const t = Date.parse(l.time.replace(/(\.\d{3})\d+/, "$1"));
  const p = logParams({ services: [l.service], stations: l.station ? [l.station] : undefined });
  if (side === "before") {
    p.set("start", new Date(t - CONTEXT_SPAN_MS).toISOString());
    p.set("end", l.time);
  } else {
    p.set("start", l.time);
    p.set("end", new Date(Math.min(t + CONTEXT_SPAN_MS, Math.max(now, t + 1000))).toISOString());
    p.set("direction", "forward");
  }
  p.set("limit", String(n + 1));
  return p;
}

export function useLogContext(l: Pick<LogLine, "time" | "service" | "station"> | null, n = 10, o: LogQueryOptions = {}) {
  const enabled = !!l && o.enabled !== false;
  const side = (s: "before" | "after") => ({
    queryKey: ["logs", "context", s, n, l?.time ?? null, l?.service ?? null, l?.station ?? null] as const,
    queryFn: () => apiFetch(`${LOGS}/lines?${logContextParams(l!, s, n)}`, logLinesSchema).then((r) => r.lines),
    enabled,
    staleTime: 60_000,
  });
  const before = useQuery(side("before"));
  const after = useQuery(side("after"));
  return { before: before.data, after: after.data, isPending: enabled && (before.isPending || after.isPending), error: before.error ?? after.error };
}

/** Asks a station for its full logs until a time (at most 2 hours away), or stops with null. Admins only. */
export function useSetLogRequest(stationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: LogRequest | null) =>
      apiFetch(`/api/device/v1/stations/${encodeURIComponent(stationId)}/desired-state/logs`, z.unknown(), {
        method: "PUT",
        body: JSON.stringify(req),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.stationStatus });
      await qc.invalidateQueries({ queryKey: keys.desired(stationId) });
    },
  });
}
